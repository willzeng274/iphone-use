import AppKit

extension App {
    func buildPanel() {
        let bounds = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        let frame = NSRect(
            x: bounds.maxX - size.width - 24, y: bounds.midY - size.height / 2, width: size.width,
            height: size.height)
        panel = FloatPanel(
            contentRect: frame, styleMask: [.borderless, .nonactivatingPanel, .resizable],
            backing: .buffered, defer: false)
        panel.title = "iphone-use"
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = false
        panel.setFrameAutosaveName("iPhoneUsePanel")
        panel.setContentSize(size)
        let root = NSView(frame: NSRect(origin: .zero, size: size))
        panel.contentView = root
        roundBox(root, ink, 25)
        root.layer?.borderWidth = 0.8
        root.layer?.borderColor = NSColor.white.withAlphaComponent(0.20).cgColor
        addPreview(to: root)
        addToolbar(to: root)
        addComposer(to: root)
        addConfirmation(to: root)
        panel.delegate = self
        applyPreferredSize()
    }

    private func addPreview(to root: NSView) {
        screen.frame = NSRect(x: 5, y: 5, width: phoneWidth, height: phoneHeight)
        screen.imageScaling = .scaleProportionallyUpOrDown
        roundBox(screen, .black, 27)
        screen.gestureHandler = { [weak self] a, b, held in self?.gesture(a, b, held) }
        screen.didScroll = { [weak self] dir in self?.command("Input.scroll", ["direction": dir]) }
        screen.setAccessibilityLabel("Live iPhone screen")
        screen.toolTip = "Click to tap · Hold to long-press · Hold and drag to move an icon"
        root.addSubview(screen)
        placeholder.frame = NSRect(
            x: 18, y: phoneHeight / 2 - 45, width: size.width - 36, height: 90)
        placeholder.alignment = .center
        placeholder.maximumNumberOfLines = 5
        placeholder.lineBreakMode = .byWordWrapping
        root.addSubview(placeholder)
    }

    private func addToolbar(to root: NSView) {
        let y = phoneHeight + 14
        mic.frame = NSRect(x: 9, y: y, width: 34, height: 34)
        mic.focusRingType = .none
        mic.isBordered = false
        mic.title = ""
        mic.imagePosition = .imageOnly
        mic.imageScaling = .scaleNone
        mic.toolTip =
            "Click to listen continuously. Speak again to steer. Hold for one instruction. Click Stop to finish."
        mic.setAccessibilityLabel("Microphone")
        mic.down = { [weak self] in self?.press() }
        mic.up = { [weak self] t in self?.release(t) }
        mic.target = self
        mic.action = #selector(toggle)
        let menu = NSMenu()
        for (title, selector) in [
            ("Ask Codex with text…", #selector(typeCommand)), ("Home Screen", #selector(home)),
            ("App Switcher", #selector(switcher)), ("Rotate Screen", #selector(rotateScreen)),
            ("Reset Window Size", #selector(resetSize)),
            ("Test voice with App Store sample", #selector(sample)),
            ("Forget session context", #selector(forgetSession)),
            ("Quit iphone-use", #selector(exitApp)),
        ] {
            let item = NSMenuItem(title: title, action: selector, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        let sharing = NSMenuItem(
            title: "Let Codex request screen images", action: #selector(toggleImages(_:)),
            keyEquivalent: "")
        sharing.state = shareWhenNeeded ? .on : .off
        sharing.target = self
        sharing.toolTip =
            "Allow on-demand screenshots for voice, typed requests and connected MCP clients. Images may include notifications."
        menu.insertItem(sharing, at: 1)
        mic.menu = menu
        root.addSubview(mic)
        bar.frame = NSRect(x: 44, y: phoneHeight + 6, width: 86, height: 51)
        dot.frame = NSRect(x: 5, y: 29, width: 5, height: 5)
        bar.addSubview(dot)
        headline.frame = NSRect(x: 12, y: 24, width: 74, height: 17)
        sub.frame = NSRect(x: 4, y: 10, width: 82, height: 15)
        bar.addSubview(headline)
        bar.addSubview(sub)
        bar.clicked = { [weak self] in self?.typeCommand() }
        bar.toolTip = "Click to ask Codex with text · Drag to move"
        root.addSubview(bar)
        func toolbar(
            _ b: NSButton, _ icon: String, _ title: String, _ x: CGFloat, _ selector: Selector
        ) {
            b.frame = NSRect(x: x, y: y + 2, width: 29, height: 30)
            b.isBordered = false
            b.focusRingType = .none
            b.imagePosition = .imageOnly
            b.image = NSImage(systemSymbolName: icon, accessibilityDescription: title)?
                .withSymbolConfiguration(.init(pointSize: 14, weight: .medium))
            b.contentTintColor = .white
            b.target = self
            b.action = selector
            b.setAccessibilityLabel(title)
            b.toolTip = title
            roundBox(b, NSColor.white.withAlphaComponent(0.075), 10)
            root.addSubview(b)
        }
        toolbar(homeButton, "square.grid.2x2", "Home Screen", 130, #selector(home))
        toolbar(appsButton, "rectangle.on.rectangle", "App Switcher", 161, #selector(switcher))
        button(
            quit, "Quit", NSRect(x: 193, y: y + 2, width: 36, height: 30), #selector(exitApp), root)
        quit.focusRingType = .none
        meter.frame = NSRect(x: 12, y: phoneHeight + 10, width: 0, height: 2)
        roundBox(meter, .systemTeal, 1)
        root.addSubview(meter)
        voice.level = { [weak self] value in
            guard let self else { return }
            let w = value == 0 ? 0 : max(value * 28, self.meter.frame.width * 0.85)
            self.meter.frame.size.width = w
            self.meter.setFrameOrigin(NSPoint(x: 26 - w / 2, y: self.screen.frame.height + 10))
        }
        progress.frame = NSRect(x: 15, y: phoneHeight + 6, width: 0, height: 2)
        roundBox(progress, .systemTeal, 1)
        root.addSubview(progress)
        quit.toolTip = "Quit iphone-use completely (⌘Q)"
    }

    private func addComposer(to root: NSView) {
        composer.frame = NSRect(x: 9, y: phoneHeight - 124, width: size.width - 18, height: 125)
        imageAnswer.frame = NSRect(x: 12, y: 16, width: size.width - 24, height: 104)
        imageAnswer.maximumNumberOfLines = 6
        imageAnswer.alignment = .center
        imageAnswer.lineBreakMode = .byWordWrapping
        imageAnswer.drawsBackground = true
        imageAnswer.backgroundColor = ink
        roundBox(imageAnswer, ink, 12)
        imageAnswer.isHidden = true
        root.addSubview(imageAnswer)
        hint.frame = NSRect(x: 10, y: 99, width: 180, height: 18)
        composer.addSubview(hint)
        roundBox(composer, ink, 15)
        history.frame = NSRect(x: 10, y: 48, width: composer.frame.width - 20, height: 43)
        history.maximumNumberOfLines = 3
        history.lineBreakMode = .byWordWrapping
        composer.addSubview(history)
        field.frame = NSRect(x: 9, y: 10, width: composer.frame.width - 18, height: 30)
        field.font = .systemFont(ofSize: 13)
        field.placeholderString = "e.g. Open Maps"
        field.bezelStyle = .roundedBezel
        field.focusRingType = .none
        field.target = self
        field.action = #selector(submit)
        field.delegate = self
        composer.addSubview(field)
        root.addSubview(composer)
        composer.isHidden = true
    }

    private func addConfirmation(to root: NSView) {
        review.frame = NSRect(x: 9, y: 12, width: size.width - 18, height: 215)
        roundBox(review, ink, 17)
        detail.frame = NSRect(x: 12, y: 51, width: review.frame.width - 24, height: 154)
        detail.maximumNumberOfLines = 10
        detail.lineBreakMode = .byWordWrapping
        review.addSubview(detail)
        button(
            cancel, "Cancel", NSRect(x: 10, y: 10, width: 85, height: 32), #selector(refuse), review
        )
        button(
            allow, "Confirm", NSRect(x: 101, y: 10, width: 107, height: 32), #selector(accept),
            review, blue)
        root.addSubview(review)
        review.isHidden = true
    }

    func button(
        _ b: NSButton, _ title: String, _ frame: NSRect, _ sel: Selector, _ container: NSView,
        _ bg: NSColor = NSColor.white.withAlphaComponent(0.095)
    ) {
        b.frame = frame
        b.title = title
        b.isBordered = false
        b.font = .systemFont(ofSize: 11.5, weight: .medium)
        b.contentTintColor = .white
        b.attributedTitle = NSAttributedString(
            string: title,
            attributes: [
                .foregroundColor: NSColor.white,
                .font: NSFont.systemFont(ofSize: 11.5, weight: .medium),
            ])
        b.target = self
        b.action = sel
        roundBox(b, bg, 10)
        container.addSubview(b)
    }

    private var availableFrame: NSRect {
        panel.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? panel.frame
    }

    func windowWillResize(_ sender: NSWindow, to proposed: NSSize) -> NSSize {
        layout.resize(from: sender.frame.size, to: proposed, in: availableFrame.size)
    }

    func windowDidResize(_ notification: Notification) { positionControls() }

    func windowDidEndLiveResize(_ notification: Notification) {
        preferredWidth = layout.shortSide(of: panel.frame.size)
        UserDefaults.standard.set(preferredWidth, forKey: "previewWidth")
    }

    func resizePreview(by delta: CGFloat) {
        let requested = layout.shortSide(of: panel.frame.size) + delta
        preferredWidth = layout.shortSide(of: layout.fit(requested, in: availableFrame.size))
        UserDefaults.standard.set(preferredWidth, forKey: "previewWidth")
        applyPreferredSize()
    }

    @objc func resetSize() {
        preferredWidth = PanelLayout.defaultWidth
        UserDefaults.standard.removeObject(forKey: "previewWidth")
        applyPreferredSize()
    }

    func layoutPhone(_ imageSize: NSSize) {
        guard imageSize.width > 0, imageSize.height > 0 else { return }
        let landscape = imageSize.width > imageSize.height
        let ratio = max(imageSize.width, imageSize.height) / min(imageSize.width, imageSize.height)
        guard landscape != layout.landscape || abs(layout.ratio - ratio) > 0.005 else { return }
        layout = PanelLayout(landscape: landscape, ratio: ratio)
        applyPreferredSize()
    }

    private func applyPreferredSize() {
        let old = panel.frame
        let bounds = availableFrame
        let fitted = layout.fit(preferredWidth, in: bounds.size)
        panel.minSize = layout.size(for: 196)
        let width = fitted.width
        let height = fitted.height
        let x = max(bounds.minX, min(bounds.maxX - width, old.midX - width / 2))
        let y = max(bounds.minY, min(bounds.maxY - height, old.maxY - height))
        panel.setFrame(NSRect(x: x, y: y, width: width, height: height), display: true)
        positionControls()
    }

    private func positionControls() {
        let width = panel.frame.width
        let w = width - 10
        let h = panel.frame.height - 58
        let extra = w - phoneWidth
        screen.frame = NSRect(x: 5, y: 5, width: w, height: h)
        screen.start = nil
        screen.overlay?.removeFromSuperlayer()
        placeholder.frame = NSRect(x: 18, y: h / 2 - 45, width: width - 36, height: 90)
        mic.setFrameOrigin(NSPoint(x: 9, y: h + 14))
        bar.frame = NSRect(x: 44, y: h + 6, width: 86 + extra, height: 51)
        headline.frame.size.width = 74 + extra
        sub.frame.size.width = 82 + extra
        homeButton.setFrameOrigin(NSPoint(x: 130 + extra, y: h + 16))
        appsButton.setFrameOrigin(NSPoint(x: 161 + extra, y: h + 16))
        quit.setFrameOrigin(NSPoint(x: 193 + extra, y: h + 16))
        meter.setFrameOrigin(NSPoint(x: 26 - meter.frame.width / 2, y: h + 10))
        progress.setFrameOrigin(NSPoint(x: 15, y: h + 6))
        composer.setFrameOrigin(NSPoint(x: 9 + extra / 2, y: h - 124))
        review.setFrameOrigin(NSPoint(x: 9 + extra / 2, y: 12))
    }
}
