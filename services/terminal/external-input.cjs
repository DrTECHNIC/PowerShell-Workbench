"use strict";

const nativeCode = `
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class PSWConsoleInput
{
    [StructLayout(LayoutKind.Sequential)]
    struct ReadControl
    {
        public uint Length;
        public uint InitialChars;
        public uint CtrlWakeupMask;
        public uint ControlKeyState;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetConsoleMode(IntPtr handle, out uint mode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetConsoleMode(IntPtr handle, uint mode);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern bool WriteConsoleW(IntPtr handle, string text, uint count, out uint written, IntPtr reserved);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern bool ReadConsoleW(IntPtr handle, [In, Out] StringBuilder buffer, uint count, out uint read, ref ReadControl control);

    public static string ReadPreparedLine(string text)
    {
        IntPtr input = GetStdHandle(-10);
        IntPtr output = GetStdHandle(-11);
        uint inputMode, outputMode;
        if (!GetConsoleMode(input, out inputMode) || !GetConsoleMode(output, out outputMode))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        const uint CookedInput = 0x0007; // Processed, line and echo input.
        const uint VirtualTerminalInput = 0x0200;
        if (!SetConsoleMode(input, (inputMode | CookedInput) & ~VirtualTerminalInput))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        try
        {
            // ReadConsole expects the initial text to have already been displayed.
            uint written, read;
            if (!WriteConsoleW(output, text, (uint)text.Length, out written, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (written != text.Length)
                throw new InvalidOperationException("Incomplete console output.");

            StringBuilder buffer = new StringBuilder(text, 32768);
            ReadControl control = new ReadControl { Length = (uint)Marshal.SizeOf(typeof(ReadControl)), InitialChars = (uint)text.Length };
            if (!ReadConsoleW(input, buffer, (uint)buffer.Capacity, out read, ref control))
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 995) return String.Empty; // Ctrl+C or aborted read.
                throw new Win32Exception(error);
            }
            if (read == 0) return String.Empty;

            string line = buffer.ToString();
            if (!line.EndsWith("\\r\\n", StringComparison.Ordinal))
                throw new InvalidOperationException("Console input was not terminated by Enter.");
            line = line.Substring(0, line.Length - 2);
            return line.IndexOf((char)26) >= 0 ? String.Empty : line;
        }
        finally
        {
            if (!SetConsoleMode(input, inputMode))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
`;

function buildExternalBootstrap(command) {
  const encoded = Buffer.from(command, "utf8").toString("base64");
  return `
$__pswText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
try {
    Add-Type -TypeDefinition @'
${nativeCode}
'@ -ErrorAction Stop
    $global:__pswPreparedCommand = $__pswText
    $global:__pswPreviousReader = (Get-Command PSConsoleHostReadLine -CommandType Function -ListImported -ErrorAction SilentlyContinue).ScriptBlock

    function global:PSConsoleHostReadLine {
        $text = $global:__pswPreparedCommand
        $reader = $global:__pswPreviousReader
        # Restore the original reader before reading the first command, including on Ctrl+C.
        if ($null -ne $reader) {
            Set-Item Function:\\global:PSConsoleHostReadLine -Value $reader
        } else {
            function global:PSConsoleHostReadLine { $Host.UI.ReadLine() }
        }
        Remove-Variable __pswPreparedCommand, __pswPreviousReader -Scope Global
        try {
            [PSWConsoleInput]::ReadPreparedLine($text)
        } catch {
            Write-Warning $_.Exception.Message
            Write-Host ('Команда для ручного ввода: ' + $text)
            return ''
        }
    }
} catch {
    Write-Warning $_.Exception.Message
    Write-Host ('Команда для ручного ввода: ' + $__pswText)
} finally {
    Remove-Variable __pswText -ErrorAction SilentlyContinue
}
`;
}

module.exports = { buildExternalBootstrap };
