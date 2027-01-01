# Exercise the same Windows launch conditions as the Rust tray. Bun.spawn's
# libuv pipes and inherited console do not cover CreateProcess + anonymous
# standard handles + CREATE_NO_WINDOW. Forward bytes without decoding them.
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 emits a JSON array as one pipeline object. Wrapping it
# in @() would add another array and make every valid command have length 1.
$launch = ConvertFrom-Json $env:LUMIVERSE_NATIVE_SMOKE_COMMAND
if ($launch.Length -lt 2) { throw 'Missing native smoke command' }
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

public static class NativePipeHost {
    // ProcessStartInfo.ArgumentList is unavailable in Windows PowerShell 5.1.
    private static string Quote(string value) {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') { slashes++; continue; }
            if (ch == '"') result.Append('\\', slashes * 2 + 1);
            else result.Append('\\', slashes);
            slashes = 0;
            result.Append(ch);
        }
        result.Append('\\', slashes * 2);
        return result.Append('"').ToString();
    }

    private static Task RunPipe(Action forward) {
        // These reads can block for the child's entire lifetime. Give each
        // stream a worker so a blocked input cannot delay output or errors.
        return Task.Factory.StartNew(forward, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
    }

    public static int Run(string executable, string[] arguments) {
        // .NET Framework constructs StandardInput with Console.InputEncoding
        // and flushes its preamble during Start(), even when only BaseStream
        // is used afterward. Match Rust's raw UTF-8 pipe without injecting a BOM.
        Console.InputEncoding = new UTF8Encoding(false);
        var quoted = new string[arguments.Length];
        for (int index = 0; index < arguments.Length; index++) quoted[index] = Quote(arguments[index]);
        using (var process = new Process()) {
            process.StartInfo = new ProcessStartInfo {
                FileName = executable,
                Arguments = string.Join(" ", quoted),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            process.Start();
            RunPipe(() => {
                try {
                    var input = Console.OpenStandardInput();
                    var destination = process.StandardInput.BaseStream;
                    var buffer = new byte[4096];
                    int count;
                    while ((count = input.Read(buffer, 0, buffer.Length)) != 0) {
                        destination.Write(buffer, 0, count);
                        // .NET Framework buffers this FileStream. Deliver each
                        // command before waiting for more input from its parent.
                        destination.Flush();
                    }
                }
                catch (IOException) { }
                finally { try { process.StandardInput.Close(); } catch (InvalidOperationException) { } }
            });
            var stdout = RunPipe(() => process.StandardOutput.BaseStream.CopyTo(Console.OpenStandardOutput()));
            var stderr = RunPipe(() => process.StandardError.BaseStream.CopyTo(Console.OpenStandardError()));
            process.WaitForExit();
            Task.WaitAll(stdout, stderr);
            return process.ExitCode;
        }
    }
}
'@
[Environment]::Exit([NativePipeHost]::Run($launch[0], [string[]]$launch[1..($launch.Length - 1)]))
