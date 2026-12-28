// 포켓LLM 맥 앱. 메뉴 막대에 머물면서 앱 안에 든 서버를 띄워 두고, 브라우저로 화면을 연다.
// 서버와 주고받는 말은 server.mjs의 connectShell에 적혀 있다.
import AppKit
import ServiceManagement

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    let stateItem = NSMenuItem(title: "켜는 중…", action: nil, keyEquivalent: "")
    let openItem = NSMenuItem(title: "포켓LLM 열기", action: #selector(openPage), keyEquivalent: "o")
    let autoItem = NSMenuItem(title: "맥을 켜면 자동으로 켜기", action: #selector(toggleAuto), keyEquivalent: "")
    // 시험할 때는 환경 변수로 다른 폴더를 쓴다.
    let home = ProcessInfo.processInfo.environment["POCKET_HOME"].map { URL(fileURLWithPath: $0) }
        ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/PocketLLM/app")
    var server: Process?, input: FileHandle?, page: URL?, buffer = Data()
    var wantOpen = true, quitting = false, fails = 0, startedAt = Date()

    func applicationDidFinishLaunching(_: Notification) {
        // 로그인할 때 자동으로 켜진 경우에는 브라우저를 띄우지 않는다.
        if let e = NSAppleEventManager.shared().currentAppleEvent, e.eventID == kAEOpenApplication,
           e.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem { wantOpen = false }
        // 윈도우 앱과 같은 인자: --hidden이면 화면을 열지 않고 켠다.
        if CommandLine.arguments.contains("--hidden") { wantOpen = false }
        let icon = NSImage(systemSymbolName: "bubble.left.and.text.bubble.right", accessibilityDescription: "포켓LLM")
        icon?.isTemplate = true
        status.button?.image = icon
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        stateItem.isEnabled = false
        openItem.isEnabled = false
        let log = NSMenuItem(title: "기록 폴더 열기", action: #selector(openLogs), keyEquivalent: "")
        let quit = NSMenuItem(title: "포켓LLM 끄기", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        for i in [stateItem, .separator(), openItem, autoItem, log, .separator(), quit] {
            if i !== quit { i.target = self }
            menu.addItem(i)
        }
        status.menu = menu
        // dmg 안에서 바로 열면 dmg를 닫을 때 앱이 꺼지고 자동 실행도 되지 않는다.
        if Bundle.main.bundlePath.hasPrefix("/Volumes/") || Bundle.main.bundlePath.contains("/AppTranslocation/") {
            let a = NSAlert()
            a.messageText = "포켓LLM을 응용 프로그램 폴더로 옮겨 주세요"
            a.informativeText = "열린 창에서 포켓LLM 아이콘을 옆의 응용 프로그램(Applications) 폴더로 끌어다 놓은 뒤, 그 폴더에서 다시 여세요."
            a.addButton(withTitle: "확인")
            NSApp.activate(ignoringOtherApps: true)
            a.runModal()
            NSApp.terminate(nil)
            return
        }
        start()
    }

    func start() {
        guard let res = Bundle.main.resourceURL, let bin = Bundle.main.executableURL?.deletingLastPathComponent() else { return }
        let logs = home.appendingPathComponent("logs")
        try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let logFile = logs.appendingPathComponent("server.log")
        if fails == 0 { FileManager.default.createFile(atPath: logFile.path, contents: nil) }
        let log = try? FileHandle(forWritingTo: logFile)
        _ = try? log?.seekToEnd()
        let p = Process(), out = Pipe(), inp = Pipe()
        p.executableURL = bin.appendingPathComponent("pocket-node")
        p.arguments = [res.appendingPathComponent("app/server.mjs").path]
        p.currentDirectoryURL = home
        var env = ProcessInfo.processInfo.environment
        env["POCKET_HOME"] = home.path
        env["POCKET_LINK"] = bin.appendingPathComponent("pocket-link").path
        env["NODE_OPTIONS"] = nil
        p.environment = env
        p.standardOutput = out
        p.standardInput = inp
        p.standardError = log ?? FileHandle.nullDevice
        buffer = Data()
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.read(d, log) }
        }
        p.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.ended(p) } }
        startedAt = Date()
        do { try p.run() } catch { fail("서버를 켜지 못했습니다: \(error.localizedDescription)"); return }
        server = p
        input = inp.fileHandleForWriting
        tell(auto: isAuto)
    }

    func read(_ d: Data, _ log: FileHandle?) {
        buffer.append(d)
        while let nl = buffer.firstIndex(of: 10) {
            let line = buffer[buffer.startIndex..<nl]
            buffer.removeSubrange(buffer.startIndex...nl)
            let mark = Data("@pocket ".utf8)
            guard line.starts(with: mark), let m = try? JSONSerialization.jsonObject(with: line.dropFirst(mark.count)) as? [String: Any] else {
                try? log?.write(contentsOf: line + [10]); continue
            }
            switch m["type"] as? String {
            case "ready":
                // 서버가 알려 준 주소는 이 컴퓨터의 것(http://localhost:번호)일 때만 받는다.
                guard let u = (m["url"] as? String).flatMap({ URL(string: $0) }), u.scheme == "http", u.host == "localhost", u.port != nil, u.user == nil else { break }
                page = u
                stateItem.title = "켜져 있음"
                openItem.isEnabled = true
                if wantOpen { wantOpen = false; openPage() }
            case "autostart": setAuto(m["on"] as? Bool ?? false, quiet: m["quiet"] as? Bool ?? false)
            default: break
            }
        }
    }

    func ended(_ p: Process) {
        guard p === server else { return }
        server = nil; input = nil; page = nil
        openItem.isEnabled = false
        if quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
        // 오래 잘 돌다가 꺼졌으면 다시 띄운다. 켜자마자 꺼지기를 되풀이하면 멈추고 알린다.
        fails = Date().timeIntervalSince(startedAt) > 60 ? 1 : fails + 1
        if fails > 3 { fail("서버가 자꾸 꺼집니다. 메뉴의 '기록 폴더 열기'에서 server.log를 확인해 주세요."); return }
        stateItem.title = "다시 켜는 중…"
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if !self.quitting { self.start() } }
    }

    func fail(_ text: String) {
        stateItem.title = "꺼져 있음"
        let a = NSAlert()
        a.alertStyle = .warning
        a.messageText = "포켓LLM을 켜지 못했습니다"
        a.informativeText = text
        NSApp.activate(ignoringOtherApps: true)
        a.runModal()
    }

    // 맥이 켜질 때 자동으로 켜기 (시스템 설정 → 일반 → 로그인 항목에 나타난다)
    var isAuto: Bool { SMAppService.mainApp.status == .enabled }
    // quiet: 처음 켤 때 서버가 넣는 기본값. 사용자가 누른 것이 아니므로 시스템 설정 창을 띄우지 않는다.
    func setAuto(_ on: Bool, quiet: Bool = false) {
        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { NSLog("autostart: %@", "\(error)") }
        if on && !quiet && SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        tell(auto: isAuto)
    }
    func tell(auto: Bool) { try? input?.write(contentsOf: Data("autostart \(auto ? "on" : "off")\n".utf8)) }

    func menuWillOpen(_: NSMenu) { autoItem.state = isAuto ? .on : .off }
    @objc func openPage() { if let page { NSWorkspace.shared.open(page) } else { wantOpen = true } }
    @objc func toggleAuto() { setAuto(!isAuto) }
    @objc func openLogs() { NSWorkspace.shared.open(home.appendingPathComponent("logs")) }

    // 이미 켜져 있을 때 앱 아이콘을 다시 누르면 화면을 연다.
    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool { openPage(); return false }

    // 서버가 엔진과 연결 프로그램을 정리하고 끝날 때까지 기다렸다가 꺼진다.
    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
        guard let p = server, p.isRunning else { return .terminateNow }
        if quitting { return .terminateLater }
        quitting = true
        stateItem.title = "끄는 중…"
        try? input?.close()
        DispatchQueue.main.asyncAfter(deadline: .now() + 9) { if p.isRunning { p.terminate() } }
        return .terminateLater
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
