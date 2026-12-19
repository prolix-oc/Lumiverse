//! One desktop host per profile. A repeat launch can only request activation.

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Resource, Runtime, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const HANDOFF_TIMEOUT: Duration = Duration::from_secs(3);
const SOCKET_TIMEOUT: Duration = Duration::from_millis(500);
const ACK: u8 = 1;

#[derive(Default)]
pub struct ActivationRequest(AtomicBool);

pub fn request_activation<R: Runtime>(app: &AppHandle<R>) {
    app.state::<ActivationRequest>()
        .0
        .store(true, Ordering::Relaxed);
    let _ = app.emit_to("main", "desktop-activation-requested", ());
}

#[tauri::command]
pub fn take_desktop_activation(request: State<'_, ActivationRequest>) -> bool {
    request.0.swap(false, Ordering::Relaxed)
}

#[derive(Serialize, Deserialize)]
struct ActivationEndpoint {
    port: u16,
    pid: u32,
    token: [u8; 16],
}

impl ActivationEndpoint {
    fn address(&self) -> SocketAddr {
        SocketAddrV4::new(Ipv4Addr::LOCALHOST, self.port).into()
    }
}

struct PrimaryInstance {
    listener: tauri::async_runtime::JoinHandle<()>,
    _lock: File,
}

impl Resource for PrimaryInstance {}

impl Drop for PrimaryInstance {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

/// Run before Tauri creates any webviews or calls the application's setup.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("desktop-activation")
        .setup(|app, _| {
            let directory = app.path().app_local_data_dir()?;
            let handle = app.clone();
            match claim_instance(&directory, move || request_activation(&handle))? {
                Some(primary) => {
                    app.resources_table().add(primary);
                }
                None => std::process::exit(0),
            }
            Ok(())
        })
        .build()
}

fn claim_instance(
    directory: &Path,
    activate: impl Fn() + Send + Sync + 'static,
) -> io::Result<Option<PrimaryInstance>> {
    fs::create_dir_all(directory)?;
    // The OS releases the lock on exit or crash. The lock file must keep the
    // same identity, and the separate endpoint can be read while it is held.
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("desktop-instance.lock"))?;
    let endpoint_path = directory.join("desktop-instance.json");
    let deadline = Instant::now() + HANDOFF_TIMEOUT;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) => {
                // The first process may still be publishing the endpoint.
                // Check the lock again if it exited before accepting us.
                if forward_activation(&endpoint_path).is_ok() {
                    return Ok(None);
                }
                if Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "The running Lumiverse Desktop instance did not accept activation",
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }

    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let endpoint = ActivationEndpoint {
        port: listener.local_addr()?.port(),
        pid: std::process::id(),
        token: uuid::Uuid::new_v4().into_bytes(),
    };
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    serde_json::to_writer(options.open(endpoint_path)?, &endpoint)?;
    let listener = tauri::async_runtime::spawn(async move {
        let result = listen_for_activation(listener, endpoint.token, activate).await;
        if let Err(error) = result {
            eprintln!("[desktop-activation] listener stopped: {error}");
        }
    });
    Ok(Some(PrimaryInstance {
        listener,
        _lock: lock,
    }))
}

fn forward_activation(path: &Path) -> io::Result<()> {
    let endpoint: ActivationEndpoint = serde_json::from_slice(&fs::read(path)?)?;
    let mut stream = TcpStream::connect_timeout(&endpoint.address(), SOCKET_TIMEOUT)?;
    stream.set_write_timeout(Some(SOCKET_TIMEOUT))?;
    stream.set_read_timeout(Some(SOCKET_TIMEOUT))?;
    #[cfg(windows)]
    unsafe {
        // Transfer the launcher's right to foreground the app to its owner.
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(endpoint.pid);
    }
    stream.write_all(&endpoint.token)?;
    let mut reply = [0];
    stream.read_exact(&mut reply)?;
    if reply == [ACK] {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid activation response",
        ))
    }
}

async fn listen_for_activation(
    listener: TcpListener,
    token: [u8; 16],
    activate: impl Fn(),
) -> io::Result<()> {
    let listener = tokio::net::TcpListener::from_std(listener)?;
    loop {
        let (mut stream, _) = listener.accept().await?;
        let _ = tokio::time::timeout(SOCKET_TIMEOUT, async {
            let mut request = [0; 16];
            stream.read_exact(&mut request).await?;
            if request == token {
                activate();
                stream.write_all(&[ACK]).await?;
            }
            Ok::<_, io::Error>(())
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{atomic::AtomicUsize, Arc, Barrier};

    #[test]
    fn simultaneous_launches_share_one_owner_and_the_next_launch_can_replace_it() {
        let root =
            std::env::temp_dir().join(format!("lumiverse-activation-{}", uuid::Uuid::new_v4()));
        let activations = Arc::new(AtomicUsize::new(0));
        let barrier = Barrier::new(2);
        let launch = || {
            barrier.wait();
            let activations = activations.clone();
            claim_instance(&root, move || {
                activations.fetch_add(1, Ordering::Relaxed);
            })
            .unwrap()
        };
        let (first, second) = std::thread::scope(|scope| {
            let first = scope.spawn(launch);
            let second = launch();
            (first.join().unwrap(), second)
        });
        assert_ne!(first.is_some(), second.is_some());
        assert_eq!(activations.load(Ordering::Relaxed), 1);

        drop((first, second));
        let replacement = claim_instance(&root, || {}).unwrap();
        assert!(replacement.is_some());
        drop(replacement);
        fs::remove_dir_all(root).unwrap();
    }
}
