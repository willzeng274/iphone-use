import AppKit

extension App {
    func receive(_ o: Object) {
        guard !ending else { return }
        if let id = o["preview"] as? Int {
            if id == draftID && voice.listening {
                draft = o["text"] as? String ?? ""
                render()
            }
            return
        }
        if let data = o["image"] as? Data {
            if ready, let img = NSImage(data: data), img.isValid {
                layoutPhone(img.size)
                screen.image = img
                screen.needsDisplay = true
                lastFrame = Date()
                placeholder.isHidden = true
            }
            return
        }
        if let fatal = o["fatal"] as? String {
            blocked = true
            offline = fatal
            render()
            return
        }
        if let status = o["status"] as? Object { updateStatus(status) }
        if let id = o["id"] as? Int, id == pending && pending != 0 { finishCommand(o) }
    }

    private func updateStatus(_ status: Object) {
        if let rect = status["size"] as? Object, let w = rect["width"] as? Double,
            let h = rect["height"] as? Double, w > 0, h > 0
        {
            deviceSize = NSSize(width: w, height: h)
        }
        let locked = status["locked"] as? Bool == true
        ready = status["connection"] as? String == "Connected" && !locked
        if !ready {
            steering = false
            replacement = nil
            let e = status["error"] as? String ?? ""
            offline = locked ? "Unlock your iPhone" : (e.isEmpty ? "Connecting over USB…" : e)
            voice.handsFree = false
            if voice.listening || voice.requesting { voice.stop() }
        }
        busy = status["busy"] as? Bool ?? false
        phase = status["phase"] as? String ?? ""
        if let t = status["transcript"] as? String, !t.isEmpty { transcript = t }
        if let r = status["review"] as? Object, let id = r["id"] as? String {
            composer.isHidden = true
            let action = r["action"] as? String ?? ""
            let context = [r["app"], r["destination"], r["nearby"]].compactMap { $0 as? String }
                .filter { !$0.isEmpty }.joined(separator: " · ")
            let info = [r["reason"] as? String, context].compactMap { $0 }.joined(separator: "\n")
            detail.stringValue = "Confirm this action\n" + action + "\n" + info
            detail.toolTip = detail.stringValue
            reviewID = id
            review.isHidden = false
            let height = (detail.stringValue as NSString).boundingRect(
                with: NSSize(width: detail.frame.width - 6, height: 1000),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                attributes: [.font: detail.font!]
            ).height
            allow.isEnabled = height <= detail.frame.height - 3
            if !allow.isEnabled {
                detail.stringValue =
                    "Action too long to review here. Cancel and use a shorter instruction."
            }
        } else {
            review.isHidden = true
            reviewID = ""
        }
        if voice.listening && (!review.isHidden || (busy && pending == 0)) { voice.stop() }
        if !busy && pending == 0
            && voice.shouldResume(
                ready: ready, blocked: ending || !composer.isHidden || !review.isHidden)
        {
            voice.start()
        }
        render()
    }

    private func finishCommand(_ o: Object) {
        pending = 0
        busy = false
        phase = ""
        reviewID = ""
        review.isHidden = true
        let wasVoice = voiceTurn
        voiceTurn = false
        if steering && voice.handsFree {
            steering = false
            message = ""
            transcript = ""
            if let args = replacement {
                replacement = nil
                command("Agent.voice", args)
            }
            render()
            return
        }
        if let r = o["result"] as? Object {
            if r["cleared"] as? Bool == true {
                note("Forgot history")
                last = ""
                return
            }
            if let t = r["transcript"] as? String { transcript = t }
            if let answer = r["screenAnswer"] as? String, ready {
                note(answer, short: "Screen reply")
                lastVoice = answer
                imageAnswer.stringValue = answer
                imageAnswer.toolTip = answer
                imageAnswer.isHidden = false
                imageTimer?.invalidate()
                imageTimer = Timer.scheduledTimer(withTimeInterval: 12, repeats: false) {
                    [weak self] _ in self?.imageAnswer.isHidden = true
                }
                if voice.shouldResume(
                    ready: ready, blocked: ending || !composer.isHidden || !review.isHidden)
                {
                    voice.start()
                }
                render()
                return
            }
            let rows = r["results"] as? [Object] ?? []
            let ok = r["verified"] as? Bool == true
            let title = rows.last?["action"] as? String ?? "Done"
            let compact =
                title.hasPrefix("Tap ")
                ? "Tapped"
                : (title.hasPrefix("Drag ")
                    ? "Dragged"
                    : (title.hasPrefix("Type ")
                        ? "Typed" : title.replacingOccurrences(of: "Open ", with: "")))
            let closing = title.hasPrefix("Close ")
            let label =
                closing ? title.replacingOccurrences(of: "Close ", with: "Closed ") : compact
            let answer = rows.last?["answer"] as? String
            let mismatch = (rows.last?["detail"] as? String)?.hasPrefix("Display mismatch") == true
            note(
                ok
                    ? "✓ " + (answer ?? label)
                    : (mismatch ? "Mismatch" : (closing ? "Check cards" : "Check screen")))
            if !transcript.isEmpty {
                let summary = rows.compactMap { row -> String? in
                    guard let action = row["action"] as? String else { return nil }
                    return action == "Inspect screen"
                        ? (row["detail"] as? String ?? action) : action
                }.joined(separator: " · ")
                lastVoice =
                    transcript + "\n"
                    + (ok ? "✓ " + summary : (rows.last?["detail"] as? String ?? "Check screen"))
            }
        } else {
            let partial = o["partial"] as? Object
            if let t = partial?["transcript"] as? String { transcript = t }
            let error = o["error"] as? String ?? "Command failed"
            if o["stopped"] as? Bool == true { voice.handsFree = false }
            let stage = partial?["phase"] as? String ?? ""
            note(error, short: Voice.notice(error, stage))
            if wasVoice { lastVoice = last }
        }
        if voice.shouldResume(
            ready: ready, blocked: ending || !composer.isHidden || !review.isHidden)
        {
            voice.start()
        }
    }

    func render() {
        guard panel != nil else { return }
        let active = busy || pending != 0 || voice.listening || voice.requesting
        let icon = active ? "stop.fill" : "mic.fill"
        let config = NSImage.SymbolConfiguration(pointSize: 15, weight: .medium)
        mic.image = NSImage(
            systemSymbolName: icon, accessibilityDescription: active ? "Stop" : "Start voice")?
            .withSymbolConfiguration(config)
        mic.contentTintColor = .white
        mic.setAccessibilityLabel(active ? "Stop" : "Start voice")
        roundBox(mic, active ? .systemRed : (ready ? blue : .darkGray), 17)
        roundBox(dot, ready ? (voice.listening ? .systemRed : .systemGreen) : .systemOrange, 3)
        let short = [
            "Checking screen": "Checking", "Review on Mac": "Confirm", "Transcribing": "Dictating",
            "Opening app": "Opening", "Finding app": "Finding", "Connecting": "Connecting",
        ]
        headline.stringValue =
            voice.requesting
            ? "Mic access"
            : (voice.listening
                ? "Listening" : (!phase.isEmpty ? (short[phase] ?? phase) : "iphone-use"))
        homeButton.isEnabled = available
        appsButton.isEnabled = available
        if !voice.listening { progress.frame.size.width = 0 }
        let idle = message.isEmpty ? "Ask Codex ›" : message
        sub.stringValue =
            ready
            ? (active
                ? (!transcript.isEmpty && !voice.listening
                    ? transcript
                    : (voice.listening
                        ? (voice.held
                            ? "Release to run" : (message.isEmpty ? "Click to stop" : message))
                        : "Click to stop")) : idle) : offline
        if voice.listening && ready {
            if voice.speaking && !voice.held {
                headline.stringValue = steering ? "Steering" : "Hearing you"
                sub.stringValue = draft.isEmpty ? "Listening…" : draft
            } else if pending != 0 {
                headline.stringValue = short[phase] ?? phase
                sub.stringValue = transcript.isEmpty ? "Talk to steer" : transcript
            }
        }
        bar.toolTip =
            (last.isEmpty ? "GPT-6.2 Sol · Personal" : last)
            + "\nClick to ask Codex with text · Drag to move"
        placeholder.stringValue =
            ready ? (lastFrame == .distantPast ? "Starting video…" : "Refreshing video…") : offline
        if !ready {
            screen.image = nil
            imageAnswer.isHidden = true
        }
        placeholder.isHidden = screen.image != nil
    }
}
