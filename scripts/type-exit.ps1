# Types a line into the console that process -TargetPid runs in, as if a person had typed it there.
# autosplit uses it to end a finished continuation with "/exit", so Claude Code's own shutdown runs and
# archives the Remote Control session (taskkill /F skips that shutdown and the session stays listed
# in the Claude app as an idle entry; measured 2026-11-10: 80 of them).
# Exit codes: 0 typed, 2 could not attach to the console, 3 could not open its input, 4 write failed.
# Windows PowerShell 5.1; keep this file ASCII.
param(
  [Parameter(Mandatory = $true)][int]$TargetPid,
  [string]$Text = '/exit',
  [int]$EnterDelayMs = 600
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AutosplitConsole {
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool WriteConsoleInputW(IntPtr h, INPUT_RECORD[] records, uint count, out uint written);

  [StructLayout(LayoutKind.Explicit, Size = 20, CharSet = CharSet.Unicode)]
  struct INPUT_RECORD {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(8)] public ushort RepeatCount;
    [FieldOffset(10)] public ushort VirtualKeyCode;
    [FieldOffset(12)] public ushort VirtualScanCode;
    [FieldOffset(14)] public char UnicodeChar;
    [FieldOffset(16)] public uint ControlKeyState;
  }

  static INPUT_RECORD Key(char c, ushort vk, bool down) {
    INPUT_RECORD r = new INPUT_RECORD();
    r.EventType = 1; // KEY_EVENT
    r.KeyDown = down ? 1 : 0;
    r.RepeatCount = 1;
    r.VirtualKeyCode = vk;
    r.UnicodeChar = c;
    return r;
  }

  static bool Write(IntPtr h, char c, ushort vk) {
    INPUT_RECORD[] pair = new INPUT_RECORD[] { Key(c, vk, true), Key(c, vk, false) };
    uint n;
    return WriteConsoleInputW(h, pair, 2, out n) && n == 2;
  }

  public static int Send(uint pid, string text, int enterDelayMs) {
    FreeConsole();
    if (!AttachConsole(pid)) return 2;
    IntPtr h = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == IntPtr.Zero || h == new IntPtr(-1)) { FreeConsole(); return 3; }
    int code = 0;
    foreach (char c in text) { if (!Write(h, c, 0)) { code = 4; break; } }
    if (code == 0) {
      // Enter goes in on its own, later: keys that arrive in one burst are read as a paste, and a pasted
      // newline is text, not "send".
      System.Threading.Thread.Sleep(enterDelayMs);
      if (!Write(h, '\r', 0x0D)) code = 4;
    }
    CloseHandle(h);
    FreeConsole();
    return code;
  }
}
'@

exit [AutosplitConsole]::Send([uint32]$TargetPid, $Text, $EnterDelayMs)
