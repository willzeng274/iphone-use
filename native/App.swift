import AppKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate {
    var panel: FloatPanel!
    let bridge = Bridge(), voice = Voice(), screen = Phone()
    let bar = TitleStrip(), mic = Mic(), quit = NSButton(), dot = NSView()
    let headline = label("iphone-use", 11.5, .semibold),
        sub = label("Connecting…", 10.5, .regular, muted)
    let homeButton = NSButton(), appsButton = NSButton(), meter = NSView(), progress = NSView(),
        hint = label("Ask Codex", 12, .semibold)
    let placeholder = label("Connecting over USB…", 12, .medium, muted)
    let composer = NSView(), field = NSTextField(), history = label("", 11, .regular, muted)
    let review = NSView(), detail = label("", 12, .medium), allow = NSButton(), cancel = NSButton()
    var ready = false, busy = false, ending = false, blocked = false, heldMic = false
    var phase = "", message = "", last = "", reviewID = "", transcript = "",
        offline = "Connecting over USB…"
    var lastVoice = ""
    let imageAnswer = label("", 12, .medium)
    var imageTimer: Timer?
    var shareWhenNeeded: Bool { !UserDefaults.standard.bool(forKey: "disableScreenImages") }
    var draftID = 0, draft = "", voiceTurn = false, steering = false
    var replacement: Object?
    var count = 0, pending = 0, subTimer: Timer?, lastFrame = Date.distantPast
    var keyMonitor: Any?
    var deviceSize = NSSize(width: 440, height: 956)
    var layout = PanelLayout(landscape: false)
    var preferredWidth: CGFloat = {
        let saved = UserDefaults.standard.double(forKey: "previewWidth")
        return saved > 0 ? saved : PanelLayout.defaultWidth
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        signal(SIGPIPE, SIG_IGN)
        buildPanel()
        connectVoice()
        connectBridge()
        installShortcuts()
        watchPreview()
        render()
        panel.orderFrontRegardless()
        do {
            try bridge.start()
            bridge.send("Control.images", ["allow": shareWhenNeeded])
        } catch {
            offline = "Node 24 is unavailable. Check your installation."
            render()
        }
    }

    private func connectVoice() {
        voice.began = { [weak self] in
            guard let self, self.voice.handsFree else { return }
            if self.pending != 0 && self.voiceTurn && self.reviewID.isEmpty {
                self.steering = true
                self.bridge.send("Control.steer")
            }
        }
        voice.discard = { [weak self] in
            guard let self else { return }
            if self.draftID != 0 { self.bridge.send("Voice.discard") }
            self.draftID = 0
            self.draft = ""
        }
        voice.preview = { [weak self] data, id in
            guard let self else { return }
            self.draftID = id
            self.bridge.send("Voice.preview", ["ticket": id, "wav": data.base64EncodedString()])
        }
        voice.clip = { [weak self] data in
            guard let self else { return }
            self.draftID = 0
            self.draft = ""
            let args: Object = [
                "wav": data.base64EncodedString(), "ticket": self.voice.finalTicket,
            ]
            if self.available {
                self.command("Agent.voice", args)
            } else if self.steering && self.voice.handsFree {
                self.replacement = args
            } else if self.ready {
                self.note("Phone busy")
            }
        }
        voice.changed = { [weak self] in self?.render() }
        voice.pause = { [weak self] fraction in
            guard let self else { return }
            self.progress.frame.size.width = (self.screen.frame.width - 20) * fraction
        }
        voice.denied = { [weak self] error in self?.note(error) }
    }

    private func connectBridge() {
        bridge.received = { [weak self] obj in self?.receive(obj) }
        bridge.ended = { [weak self] in
            guard let self else { return }
            if self.ending {
                NSApp.reply(toApplicationShouldTerminate: true)
                return
            }
            self.ready = false
            self.voice.handsFree = false
            self.voice.stop()
            if !self.blocked { self.offline = "Controller stopped. Quit and reopen iphone-use." }
            self.render()
        }
    }

    private func installShortcuts() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) {
            [weak self] e in
            guard let self else { return e }
            if e.type == .keyDown && e.modifierFlags.contains(.command) {
                switch e.charactersIgnoringModifiers {
                case "q", "w":
                    self.exitApp()
                    return nil
                case "l":
                    self.typeCommand()
                    return nil
                case "=", "+":
                    self.resizePreview(by: 32)
                    return nil
                case "-":
                    self.resizePreview(by: -32)
                    return nil
                case "0":
                    self.resetSize()
                    return nil
                case "1":
                    self.home()
                    return nil
                case "2":
                    self.switcher()
                    return nil
                case "3":
                    self.rotateScreen()
                    return nil
                default: break
                }
            }
            if e.keyCode == 53 && e.type == .keyDown {
                self.stop()
                return nil
            }
            if e.keyCode == 49 && self.composer.isHidden && self.review.isHidden {
                if e.type == .keyDown && !e.isARepeat { self.press() }
                if e.type == .keyUp { self.release(1) }
                return nil
            }
            return e
        }
    }

    private func watchPreview() {
        Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in
            guard let self, self.ready, self.screen.image != nil,
                Date().timeIntervalSince(self.lastFrame) > 1.8
            else { return }
            self.screen.image = nil
            self.placeholder.stringValue = "Refreshing video…"
            self.placeholder.isHidden = false
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
        -> Bool
    {
        panel.orderFrontRegardless()
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if ending || !bridge.task.isRunning { return .terminateNow }
        ending = true
        panel.orderOut(nil)
        voice.handsFree = false
        voice.stop()
        bridge.send("quit")
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            if self?.bridge.task.isRunning == true { self?.bridge.task.terminate() }
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
    @objc func exitApp() { NSApp.terminate(nil) }
    @objc func toggleImages(_ sender: NSMenuItem) {
        let wasOn = shareWhenNeeded
        UserDefaults.standard.set(wasOn, forKey: "disableScreenImages")
        sender.state = shareWhenNeeded ? .on : .off
        bridge.send("Control.images", ["allow": shareWhenNeeded])
        if wasOn && (busy || pending != 0) { stop() }
        imageAnswer.isHidden = true
    }
    @objc func typeCommand() {
        imageAnswer.isHidden = true
        guard review.isHidden else { return }
        if !composer.isHidden {
            composer.isHidden = true
            panel.makeFirstResponder(nil)
            return
        }
        if voice.listening || voice.handsFree {
            voice.handsFree = false
            voice.held = false
            voice.stop()
        }
        history.stringValue =
            lastVoice.isEmpty
            ? (last.isEmpty ? "Tell Codex what to do on your iPhone. Press Return to run." : last)
            : lastVoice
        history.toolTip = history.stringValue
        composer.isHidden = false
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(field)
    }
    @objc func submit() {
        let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty && available else { return }
        field.stringValue = ""
        composer.isHidden = true
        panel.makeFirstResponder(nil)
        command("Agent.run", ["text": text])
    }
    var available: Bool { ready && !busy && pending == 0 && reviewID.isEmpty }
    func gesture(_ a: NSPoint, _ b: NSPoint, _ held: Bool) {
        guard available && Date().timeIntervalSince(lastFrame) < 2.5 else { return }
        guard let image = screen.image,
            (image.size.width > image.size.height) == (deviceSize.width > deviceSize.height)
        else {
            note("Rotating…")
            return
        }
        let from = PanelLayout.devicePoint(a, preview: screen.bounds.size, device: deviceSize)
        let to = PanelLayout.devicePoint(b, preview: screen.bounds.size, device: deviceSize)
        if hypot(a.x - b.x, a.y - b.y) < 4 {
            command(held ? "Input.longPress" : "Input.tap", ["x": from.x, "y": from.y])
        } else {
            command(
                held ? "Input.holdDrag" : "Input.drag",
                ["fromX": from.x, "fromY": from.y, "toX": to.x, "toY": to.y])
        }
    }
    @objc func rotateScreen() {
        command(
            "Input.gesture",
            ["name": deviceSize.width > deviceSize.height ? "portrait" : "landscape"])
    }
    @objc func home() { command("Device.home") }
    @objc func switcher() { command("Device.appSwitcher") }
    @objc func forgetSession() {
        guard !busy && pending == 0 && reviewID.isEmpty else { return }
        imageAnswer.stringValue = ""
        imageAnswer.toolTip = nil
        imageAnswer.isHidden = true
        voice.held = false
        heldMic = false
        voice.handsFree = false
        voice.stop()
        composer.isHidden = true
        field.stringValue = ""
        history.stringValue = ""
        history.toolTip = nil
        lastVoice = ""
        last = ""
        transcript = ""
        message = ""
        count += 1
        pending = count
        bridge.send("Session.clear", [:], pending)
    }
    @objc func sample() {
        guard available && !voice.listening && !voice.requesting else { return }
        if let url = Bundle.main.url(forResource: "sample", withExtension: "wav"),
            let data = try? Data(contentsOf: url)
        {
            voice.handsFree = false
            voice.receiveSample(data)
        }
    }
    @objc func toggle() {
        press()
        release(0)
    }
    func press() {
        if busy || pending != 0 || voice.listening || voice.handsFree || voice.requesting {
            heldMic = false
            stop()
            return
        }
        guard ready else {
            render()
            return
        }
        composer.isHidden = true
        message = ""
        transcript = ""
        heldMic = true
        voice.held = true
        voice.start()
    }
    func release(_ duration: Double) {
        guard heldMic else { return }
        heldMic = false
        voice.held = false
        guard voice.requesting || voice.listening else { return }
        if duration < 0.42 || voice.requesting {
            voice.handsFree = true
            render()
        } else {
            voice.handsFree = false
            voice.finish()
        }
    }
    func stop() {
        steering = false
        replacement = nil
        composer.isHidden = true
        heldMic = false
        voice.handsFree = false
        voice.held = false
        voice.stop()
        if busy || pending != 0 || !reviewID.isEmpty { bridge.send("Control.stop") }
        note("Stopped")
    }
    func command(_ method: String, _ params: Object = [:]) {
        guard available else { return }
        imageAnswer.isHidden = true
        voiceTurn = method == "Agent.voice"
        steering = false
        if voice.listening && !voiceTurn { voice.stop() }
        composer.isHidden = true
        count += 1
        pending = count
        message = ""
        transcript = params["text"] as? String ?? ""
        phase = method == "Agent.voice" ? "Transcribing" : "Working"
        var args = params
        if voiceTurn || method == "Agent.run" { args["allowVision"] = shareWhenNeeded }
        render()
        bridge.send(method, args, pending)
    }
    @objc func refuse() { confirm(false) }
    @objc func accept() { confirm(true) }
    func confirm(_ ok: Bool) {
        bridge.send("Control.confirm", ["id": reviewID, "allow": ok])
        review.isHidden = true
    }
    func note(_ s: String, short: String? = nil) {
        message = short ?? s
        last = transcript.isEmpty ? s : transcript + "\n" + s
        if !transcript.isEmpty { lastVoice = last }
        subTimer?.invalidate()
        subTimer = Timer.scheduledTimer(withTimeInterval: 7, repeats: false) { [weak self] _ in
            self?.message = ""
            self?.render()
        }
        render()
    }
}
