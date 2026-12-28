// 포켓LLM 윈도우 앱. 작업 표시줄 오른쪽(트레이)에 머물면서 함께 설치된 서버를 띄워 두고, 브라우저로 화면을 연다.
// 윈도우 10과 11에 들어 있는 .NET Framework 4.8로 돌아서 따로 설치할 것이 없다.
// 서버와 주고받는 말은 server.mjs의 connectShell에 적혀 있다.
//   PocketLLM.exe            켜고 화면을 연다(이미 켜져 있으면 화면만 연다)
//   PocketLLM.exe --hidden   화면을 열지 않고 켠다(윈도우에 로그인할 때)
//   PocketLLM.exe --quit     켜져 있는 앱을 끄고, 꺼질 때까지 기다린다(설치와 제거 프로그램이 쓴다)
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("포켓LLM")]
[assembly: System.Reflection.AssemblyProduct("포켓LLM")]
[assembly: System.Reflection.AssemblyCopyright("Copyright 2026 DrunkenPoy. Apache License 2.0")]

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        bool quit = Array.IndexOf(args, "--quit") >= 0, hidden = Array.IndexOf(args, "--hidden") >= 0;
        bool first;
        using (var mutex = new Mutex(true, "Local\\PocketLLM.app", out first))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\PocketLLM.show"))
        using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\PocketLLM.quit"))
        {
            if (quit)
            {
                if (first) return 0;
                stop.Set();
                try { return mutex.WaitOne(20000) ? 0 : 1; } catch (AbandonedMutexException) { return 0; }
            }
            if (!first) { if (!hidden) show.Set(); return 0; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var app = new Tray(!hidden, show, stop)) Application.Run(app);
            mutex.ReleaseMutex();
            return 0;
        }
    }
}

class Tray : ApplicationContext
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run", RunName = "PocketLLM";
    readonly string dir = AppDomain.CurrentDomain.BaseDirectory;
    readonly string home = Environment.GetEnvironmentVariable("POCKET_HOME")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PocketLLM", "app");
    readonly NotifyIcon icon = new NotifyIcon();
    readonly MenuItem state = new MenuItem("켜는 중…") { Enabled = false }, open, auto;
    readonly Control ui = new Control();
    readonly Job job = new Job();
    readonly RegisteredWaitHandle onShow, onStop;
    Process server; StreamWriter log; string page; bool wantOpen, quitting; int fails; DateTime startedAt;

    public Tray(bool openPage, WaitHandle show, WaitHandle stop)
    {
        wantOpen = openPage;
        ui.CreateControl(); var _ = ui.Handle; // 다른 스레드에서 온 일을 화면 스레드로 넘기는 데 쓴다
        open = new MenuItem("포켓LLM 열기", (s, e) => OpenPage()) { Enabled = false, DefaultItem = true };
        auto = new MenuItem("윈도우를 켜면 자동으로 켜기", (s, e) => SetAuto(!IsAuto));
        var menu = new ContextMenu(new[] { state, new MenuItem("-"), open, auto,
            new MenuItem("기록 폴더 열기", (s, e) => Shell(Path.Combine(home, "logs"))), new MenuItem("-"), new MenuItem("포켓LLM 끄기", (s, e) => Quit()) });
        menu.Popup += (s, e) => auto.Checked = IsAuto;
        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.Text = "포켓LLM"; icon.ContextMenu = menu; icon.Visible = true;
        icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) OpenPage(); };
        onShow = ThreadPool.RegisterWaitForSingleObject(show, (s, t) => Ui(OpenPage), null, -1, false);
        onStop = ThreadPool.RegisterWaitForSingleObject(stop, (s, t) => Ui(Quit), null, -1, false);
        SystemEvents.SessionEnding += (s, e) => Quit();
        Start();
    }
    void Ui(Action a) { try { ui.BeginInvoke(a); } catch (InvalidOperationException) { } }

    void Start()
    {
        try
        {
            Directory.CreateDirectory(Path.Combine(home, "logs"));
            if (log == null) log = new StreamWriter(new FileStream(Path.Combine(home, "logs", "server.log"), FileMode.Create, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false)) { AutoFlush = true };
            var info = new ProcessStartInfo(Path.Combine(dir, "pocket-node.exe"), "\"" + Path.Combine(dir, "app", "server.mjs") + "\"")
            {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = home,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            };
            info.EnvironmentVariables["POCKET_HOME"] = home;
            info.EnvironmentVariables["POCKET_LINK"] = Path.Combine(dir, "pocket-link.exe");
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            var p = new Process { StartInfo = info, EnableRaisingEvents = true };
            p.OutputDataReceived += (s, e) => { if (e.Data != null) Ui(() => Read(e.Data)); };
            p.ErrorDataReceived += (s, e) => { if (e.Data != null) Ui(() => log.WriteLine(e.Data)); };
            p.Exited += (s, e) => Ui(() => Ended(p));
            startedAt = DateTime.UtcNow;
            p.Start();
            job.Add(p); // 이 앱이 강제로 꺼져도 서버와 엔진이 남지 않게 한다
            server = p;
            p.BeginOutputReadLine(); p.BeginErrorReadLine();
            Tell();
        }
        catch (Exception e) { Fail("서버를 켜지 못했습니다: " + e.Message); }
    }

    void Read(string line)
    {
        const string mark = "@pocket ";
        if (!line.StartsWith(mark)) { log.WriteLine(line); return; }
        // 서버가 보내는 말은 몇 가지뿐이라 JSON 라이브러리를 쓰지 않는다.
        var url = Regex.Match(line, "\"type\":\"ready\",\"url\":\"(http://localhost:\\d+)\"");
        if (url.Success)
        {
            page = url.Groups[1].Value; open.Enabled = true; state.Text = "켜져 있음";
            if (wantOpen) { wantOpen = false; OpenPage(); }
        }
        var on = Regex.Match(line, "\"type\":\"autostart\",\"on\":(true|false)");
        if (on.Success) SetAuto(on.Groups[1].Value == "true");
        var awake = Regex.Match(line, "\"type\":\"awake\",\"on\":(true|false)");
        if (awake.Success) Awake(awake.Groups[1].Value == "true");
    }

    // 답변을 만들거나 모델을 받는 동안 PC가 잠들지 않게 한다(화면은 꺼져도 된다).
    // 이 설정은 부른 스레드에 묶이므로 늘 화면 스레드에서 부른다. 앱이 꺼지면 함께 풀린다.
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    void Awake(bool on) { try { SetThreadExecutionState(on ? 0x80000001u : 0x80000000u); } catch (Exception) { } } // ES_CONTINUOUS | ES_SYSTEM_REQUIRED

    void Ended(Process p)
    {
        if (p != server) return;
        server = null; page = null; open.Enabled = false; Awake(false);
        if (quitting) { ExitThread(); return; }
        // 오래 잘 돌다가 꺼졌으면 다시 띄운다. 켜자마자 꺼지기를 되풀이하면 멈추고 알린다.
        fails = (DateTime.UtcNow - startedAt).TotalSeconds > 60 ? 1 : fails + 1;
        if (fails > 3) { Fail("서버가 자꾸 꺼집니다. 트레이 메뉴의 '기록 폴더 열기'에서 server.log를 확인해 주세요."); return; }
        state.Text = "다시 켜는 중…";
        var t = new System.Windows.Forms.Timer { Interval = 2000 };
        t.Tick += (s, e) => { t.Dispose(); if (!quitting) Start(); };
        t.Start();
    }
    void Fail(string text)
    {
        state.Text = "꺼져 있음";
        MessageBox.Show(text, "포켓LLM을 켜지 못했습니다", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    bool IsAuto { get { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue(RunName) != null; } }
    void SetAuto(bool on)
    {
        try
        {
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
                if (on) k.SetValue(RunName, "\"" + Application.ExecutablePath + "\" --hidden"); else k.DeleteValue(RunName, false);
        }
        catch (Exception e) { log.WriteLine("autostart: " + e.Message); }
        Tell();
    }
    void Tell() { try { server.StandardInput.WriteLine("autostart " + (IsAuto ? "on" : "off")); server.StandardInput.Flush(); } catch (Exception) { } }

    void OpenPage() { if (page != null) Shell(page); else wantOpen = true; }
    void Shell(string what) { try { Process.Start(new ProcessStartInfo(what) { UseShellExecute = true }); } catch (Exception e) { log.WriteLine("open: " + e.Message); } }

    // 서버가 엔진과 연결 프로그램을 정리하고 끝날 때까지 기다렸다가 꺼진다.
    void Quit()
    {
        if (quitting) return;
        quitting = true; state.Text = "끄는 중…";
        if (server == null) { ExitThread(); return; }
        try { server.StandardInput.Close(); } catch (Exception) { }
        var t = new System.Windows.Forms.Timer { Interval = 9000 };
        t.Tick += (s, e) => { t.Dispose(); ExitThread(); };
        t.Start();
    }
    protected override void ExitThreadCore() { icon.Visible = false; onShow.Unregister(null); onStop.Unregister(null); job.Dispose(); base.ExitThreadCore(); }
}

// 이 앱이 끝나면 함께 끝나는 프로세스 묶음(Windows Job Object)
class Job : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct Basic { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)]
    struct Extended { public Basic BasicLimitInformation; public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended info, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    IntPtr handle = CreateJobObject(IntPtr.Zero, null);
    public Job()
    {
        var info = new Extended(); info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        SetInformationJobObject(handle, 9, ref info, Marshal.SizeOf(typeof(Extended)));
    }
    public void Add(Process p) { AssignProcessToJobObject(handle, p.Handle); }
    public void Dispose() { if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; } }
}
