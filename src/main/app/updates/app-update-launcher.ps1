param([Parameter(Mandatory=$true)][string]$Worker, [Parameter(Mandatory=$true)][string]$Plan)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
namespace PiKins {
  public static class UpdateLauncher {
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
      public uint cb; public IntPtr reserved, desktop, title;
      public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
      public ushort show, reservedSize; public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    public static void Start(string command, string cwd) {
      StartupInfo startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(typeof(StartupInfo));
      ProcessInfo process;
      // BREAKAWAY_FROM_JOB | CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP.
      // Fail closed if Windows policy does not permit an independent worker.
      if (!CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x01000000 | 0x08000000 | 0x00000200, IntPtr.Zero, cwd, ref startup, out process)) throw new Win32Exception(Marshal.GetLastWin32Error());
      CloseHandle(process.thread); CloseHandle(process.process);
    }
  }
}
'@
function Quote-UpdateArgument([string]$Value) {
    return '"' + [regex]::Replace([regex]::Replace($Value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
}
$Executable = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$Line = (Quote-UpdateArgument $Executable) + ' -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + (Quote-UpdateArgument $Worker) + ' -Plan ' + (Quote-UpdateArgument $Plan)
[PiKins.UpdateLauncher]::Start($Line, (Split-Path -Parent $Plan))
