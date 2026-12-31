param([Parameter(Mandatory=$true)][string]$CommandLine, [Parameter(Mandatory=$true)][string]$WorkingDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
namespace PiKins {
  public static class ProjectProcess {
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
      public uint cb; public IntPtr reserved, desktop, title;
      public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
      public ushort show, reservedSize; public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo info; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
      public long processTime, jobTime; public uint flags;
      public UIntPtr minWorking, maxWorking; public uint activeLimit;
      public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
      public BasicLimits basic; public IoCounters io;
      public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
      public long userTime, kernelTime, periodUserTime, periodKernelTime;
      public uint faults, totalProcesses, activeProcesses, terminatedProcesses;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public static int Run(string command, string cwd) {
      IntPtr job = CreateJobObject(IntPtr.Zero, null), attributes = IntPtr.Zero, jobValue = IntPtr.Zero;
      ProcessInfo process = new ProcessInfo(); bool initialized = false;
      if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
      try {
        Limits limits = new Limits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
        Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(Limits))));
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        attributes = Marshal.AllocHGlobal(size);
        Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size)); initialized = true;
        jobValue = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobValue, job);
        Check(UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x2000D), jobValue, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)); // JOB_LIST (Windows 10+)
        StartupInfoEx startup = new StartupInfoEx(); startup.info.cb = (uint)Marshal.SizeOf(typeof(StartupInfoEx));
        startup.info.flags = 0x100; startup.info.input = GetStdHandle(-10); startup.info.output = GetStdHandle(-11); startup.info.error = GetStdHandle(-12);
        Check(SetHandleInformation(startup.info.input, 1, 1)); Check(SetHandleInformation(startup.info.output, 1, 1)); Check(SetHandleInformation(startup.info.error, 1, 1));
        startup.attributes = attributes;
        Check(CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x80000, IntPtr.Zero, cwd, ref startup, out process));
        if (WaitForSingleObject(process.process, 0xFFFFFFFF) != 0) throw new Win32Exception(Marshal.GetLastWin32Error());
        Accounting info;
        do { Check(QueryInformationJobObject(job, 1, out info, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)); if (info.activeProcesses != 0) Thread.Sleep(20); } while (info.activeProcesses != 0);
        uint code; Check(GetExitCodeProcess(process.process, out code)); return unchecked((int)code);
      } finally {
        CloseHandle(job);
        if (process.thread != IntPtr.Zero) CloseHandle(process.thread);
        if (process.process != IntPtr.Zero) CloseHandle(process.process);
        if (initialized) DeleteProcThreadAttributeList(attributes);
        if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
        if (jobValue != IntPtr.Zero) Marshal.FreeHGlobal(jobValue);
      }
    }
  }
}
'@
exit [PiKins.ProjectProcess]::Run($CommandLine, $WorkingDirectory)
