//! Session ownership survives the launcher PID exiting. Windows jobs are also
//! closed by the OS if Desktop crashes, terminating all remaining descendants.
use std::io;
use std::process::{Child, Command};
use std::sync::{Arc, Mutex};

#[cfg(unix)]
type PlatformTree = u32;
#[cfg(windows)]
type PlatformTree = windows_job::Job;

pub(crate) struct ProcessTree {
    tree: Mutex<Option<PlatformTree>>,
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    fn alive(pid: u32) -> bool {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    #[test]
    fn descendants_are_owned_after_the_launcher_exits() {
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "sleep 30 & echo $!; exit 0"])
            .stdout(Stdio::piped());
        let (mut child, tree) = ProcessTree::spawn(&mut command).unwrap();
        let mut pid = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut pid)
            .unwrap();
        let pid: u32 = pid.trim().parse().unwrap();
        child.wait().unwrap();
        assert!(alive(pid));
        tree.terminate();
        let deadline = Instant::now() + Duration::from_secs(3);
        while alive(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!alive(pid), "descendant {pid} survived tree cleanup");
        tree.terminate(); // idempotent, including the eventual Drop
    }

    #[test]
    fn dropping_ownership_terminates_a_running_launcher() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let (mut child, tree) = ProcessTree::spawn(&mut command).unwrap();
        drop(tree);
        assert!(!child.wait().unwrap().success());
    }
}

impl ProcessTree {
    pub(crate) fn spawn(command: &mut Command) -> io::Result<(Child, Arc<Self>)> {
        command.env("BUN_FEATURE_FLAG_NO_ORPHANS", "1");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
            let child = command.spawn()?;
            let tree = child.id();
            Ok((
                child,
                Arc::new(Self {
                    tree: Mutex::new(Some(tree)),
                }),
            ))
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Assign the job before the launcher can create any descendants.
            command.creation_flags(0x0800_0000 | 0x0000_0004); // NO_WINDOW | SUSPENDED
            let job = windows_job::Job::new()?;
            let mut child = command.spawn()?;
            if let Err(error) = job.assign_and_resume(&child) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok((
                child,
                Arc::new(Self {
                    tree: Mutex::new(Some(job)),
                }),
            ))
        }
    }

    pub(crate) fn terminate(&self) {
        // Consume ownership exactly once: a later Drop must never signal a
        // process group whose numeric ID could have been reused.
        if let Some(tree) = self.tree.lock().unwrap().take() {
            #[cfg(unix)]
            {
                let _ = Command::new("kill")
                    .args(["-KILL", "--", &format!("-{tree}")])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status();
            }
            #[cfg(windows)]
            drop(tree); // kill-on-close applies even after the launcher exited
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(windows)]
mod windows_job {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows::Win32::System::JobObjects::*;
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    // A job handle is safe to move between Desktop's watcher and UI threads.
    // Store its address as an integer; only this owner ever closes it.
    pub(super) struct Job(isize);
    impl Job {
        pub(super) fn new() -> io::Result<Self> {
            unsafe {
                let handle = CreateJobObjectW(None, windows::core::PCWSTR::null())
                    .map_err(io::Error::other)?;
                let job = Self(handle.0 as isize);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &limits as *const _ as _,
                    std::mem::size_of_val(&limits) as u32,
                )
                .map_err(io::Error::other)?;
                Ok(job)
            }
        }

        pub(super) fn assign_and_resume(&self, child: &Child) -> io::Result<()> {
            unsafe {
                AssignProcessToJobObject(HANDLE(self.0 as _), HANDLE(child.as_raw_handle()))
                    .map_err(io::Error::other)?;
                let snapshot =
                    CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).map_err(io::Error::other)?;
                let result = (|| {
                    let mut entry = THREADENTRY32 {
                        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
                        ..Default::default()
                    };
                    Thread32First(snapshot, &mut entry).map_err(io::Error::other)?;
                    loop {
                        if entry.th32OwnerProcessID == child.id() {
                            let thread =
                                OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                                    .map_err(io::Error::other)?;
                            let resumed = ResumeThread(thread);
                            let error = io::Error::last_os_error();
                            let _ = CloseHandle(thread);
                            return if resumed == u32::MAX {
                                Err(error)
                            } else {
                                Ok(())
                            };
                        }
                        Thread32Next(snapshot, &mut entry).map_err(io::Error::other)?;
                    }
                })();
                let _ = CloseHandle(snapshot);
                result
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(HANDLE(self.0 as _));
            }
        }
    }
}
