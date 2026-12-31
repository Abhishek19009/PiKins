import { spawn } from 'node:child_process';
import type { BrowserWindow } from 'electron';

export function physicalKeyboardSmokeEnabled(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && env.PIKINS_PHYSICAL_KEYBOARD_SMOKE === '1';
}

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class PiKinsTestKeys {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public KEYBDINPUT keyboard; [FieldOffset(0)] public MOUSEINPUT mouse; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION data; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  public static long Expected;
  static HashSet<int> held = new HashSet<int>();
  public static void VerifyFocus() {
    var actual = GetForegroundWindow().ToInt64();
    if (actual != Expected) throw new Exception("Test window is not foreground: expected HWND=" + Expected + ", actual HWND=" + actual + ". Keep the desktop unlocked and do not interact with other windows.");
  }
  public static void Focus() {
    if (held.Count != 0) throw new Exception("Refusing to refocus while fixture keys are held.");
    var window = new IntPtr(Expected); var own = GetCurrentThreadId();
    var foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    var target = GetWindowThreadProcessId(window, IntPtr.Zero);
    bool first = foreground != own && AttachThreadInput(own, foreground, true);
    bool second = target != own && target != foreground && AttachThreadInput(own, target, true);
    try { BringWindowToTop(window); SetForegroundWindow(window); SetFocus(window); }
    finally { if (second) AttachThreadInput(own, target, false); if (first) AttachThreadInput(own, foreground, false); }
    VerifyFocus();
  }
  public static void Send(int scan, bool up) {
    if (scan != 41 && scan != 56) throw new Exception("Unsupported fixture key.");
    if (!up) VerifyFocus();
    var input = new INPUT { type = 1, data = new UNION { keyboard = new KEYBDINPUT { wScan = (ushort)scan, dwFlags = (uint)(8 | (up ? 2 : 0)) } } };
    var sent = SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
    if (sent != 1) throw new Exception("SendInput refused scan=" + scan + ", up=" + up + ", sent=" + sent + ", Win32 error=" + Marshal.GetLastWin32Error());
    if (up) held.Remove(scan); else held.Add(scan);
  }
  public static void Release() { foreach (var scan in new List<int>(held)) Send(scan, true); }
}
'@
try {
  [Console]::Out.WriteLine('ready')
  while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -eq 'quit') { break }
    $parts = $line.Split(':')
    try {
      if ($parts[0] -eq 'window') { [PiKinsTestKeys]::Expected = [long]::Parse($parts[1]) }
      elseif ($parts[0] -eq 'focus') { [PiKinsTestKeys]::Focus() }
      elseif ($parts[0] -eq 'check') { [PiKinsTestKeys]::VerifyFocus() }
      else { [PiKinsTestKeys]::Send([int]::Parse($parts[1]), $parts[0] -eq 'up') }
      [Console]::Out.WriteLine('ok')
    } catch { [Console]::Out.WriteLine('failed:' + $_.Exception.Message) }
  }
} finally { [PiKinsTestKeys]::Release() }
`;

interface KeyboardFixtureOptions {
  spawn?: typeof spawn;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  focusAttempts?: number;
  focusDelayMs?: number;
}
export async function windowsTestKeyboard(win: BrowserWindow, options: KeyboardFixtureOptions = {}): Promise<{ focus(): Promise<void>; verifyFocus(): Promise<void>; down(key: 'alt' | 'backquote'): Promise<void>; up(key: 'alt' | 'backquote'): Promise<void>; close(): Promise<void> } | undefined> {
  if ((options.platform ?? process.platform) !== 'win32') return undefined;
  const child = (options.spawn ?? spawn)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '', stderr = '', stopped: string | undefined;
  const held = new Set<string>(), lines: string[] = [], waiters: Array<(line: string) => void> = [];
  const line = (value: string) => { const waiter = waiters.shift(); if (waiter) waiter(value); else lines.push(value); };
  child.stdout!.setEncoding('utf8'); child.stdout!.on('data', chunk => { buffer += chunk; let at: number; while ((at = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, at).trim()); buffer = buffer.slice(at + 1); } });
  child.stderr!.setEncoding('utf8'); child.stderr!.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const stop = (reason: string) => { stopped = reason; while (waiters.length) waiters.shift()!(`failed:${reason}`); };
  child.on('error', error => stop(error.message));
  child.on('exit', (code, signal) => stop(`process exited code=${code}, signal=${signal}`));
  const next = () => new Promise<string>((resolve, reject) => {
    if (lines.length) { resolve(lines.shift()!); return; }
    if (stopped) { reject(new Error(stopped)); return; }
    const receive = (value: string) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => {
      const index = waiters.indexOf(receive); if (index >= 0) waiters.splice(index, 1);
      reject(new Error('response timed out'));
    }, options.timeoutMs ?? 10_000);
    waiters.push(receive);
  });
  const command = async (value: string) => {
    try {
      if (stopped) throw new Error(stopped);
      child.stdin!.write(value + '\n');
      const response = await next(); if (response !== 'ok') throw new Error(response);
    } catch (error) {
      throw new Error(`Windows keyboard command ${value} failed: ${error instanceof Error ? error.message : String(error)}; Electron focused=${!win.isDestroyed() && win.isFocused()}; stderr=${stderr || '(empty)'}`);
    }
  };
  const close = async () => {
    if (stopped) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { child.kill(); resolve(); }, 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.stdin!.end('quit\n');
    });
  };
  try {
    const ready = await next(); if (ready !== 'ready') throw new Error(`Windows keyboard fixture did not initialize: ${ready}; stderr=${stderr}`);
    const handle = win.getNativeWindowHandle(), id = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
    await command('window:' + id);
  } catch (error) { await close(); throw error; }
  return {
    focus: async () => {
      if (held.size) throw new Error('Refusing to refocus while fixture keys are held.');
      for (let attempt = 1; ; attempt++) {
        try { await command('focus'); return; }
        catch (error) {
          if (stopped || !(error instanceof Error) || !error.message.includes('Test window is not foreground:') || attempt >= (options.focusAttempts ?? 20)) throw error;
          await new Promise(resolve => setTimeout(resolve, options.focusDelayMs ?? 100));
        }
      }
    },
    verifyFocus: () => command('check'),
    down: async key => { await command(`down:${key === 'alt' ? 56 : 41}`); held.add(key); },
    up: async key => { await command(`up:${key === 'alt' ? 56 : 41}`); held.delete(key); },
    close,
  };
}
