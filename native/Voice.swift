import AVFoundation
import AppKit

// Audio is kept in memory. The input tap feeds 16 kHz signed PCM to the main queue.
// One click enables endpointing. A sustained press uses explicit release instead.
final class Voice {
    var clip: (Data) -> Void = { _ in }
    var denied: (String) -> Void = { _ in }
    var changed: () -> Void = {}
    var pause: (CGFloat) -> Void = { _ in }
    var handsFree = false
    var held = false
    var began: () -> Void = {}
    var preview: (Data, Int) -> Void = { _, _ in }
    var discard: () -> Void = {}
    private var ticket = 0, candidate = 0, lastPreview = 0
    var finalTicket = 0
    var speaking: Bool { loud }
    private let endpoint = 13120  // 820 ms, including speculative dictation
    private var announced = false
    private var peak: Float = 0
    private var floor: Float = 1
    private var tail = [Int16]()
    var level: (CGFloat) -> Void = { _ in }
    private func resetPhrase() {
        pcm.removeAll(keepingCapacity: true)
        samples = 0
        silent = 0
        speech = 0
        loud = false
        lastPreview = 0
        candidate = 0
        announced = false
        peak = 0
        floor = 1
        pause(0)
    }
    var listening: Bool { engine != nil }
    var requesting = false
    private var generation = 0
    private var engine: AVAudioEngine?
    private var pcm = Data()
    private var samples = 0
    private var silent = 0
    private var speech = 0
    private var loud = false
    private var noise: Float = 0.0008
    func shouldResume(ready: Bool, blocked: Bool) -> Bool {
        handsFree && ready && !blocked && !held && !requesting && !listening
    }
    func start() {
        guard !listening && !requesting else { return }
        let auth = AVCaptureDevice.authorizationStatus(for: .audio)
        if auth == .notDetermined {
            requesting = true
            let id = generation
            changed()
            AVCaptureDevice.requestAccess(for: .audio) { ok in
                DispatchQueue.main.async {
                    self.requesting = false
                    if id != self.generation { return }
                    if ok && (self.handsFree || self.held) {
                        self.start()
                    } else if !ok {
                        self.fail("Allow Microphone in System Settings → Privacy & Security.")
                    }
                }
            }
            return
        }
        guard auth == .authorized else {
            fail("Allow Microphone in System Settings → Privacy & Security.")
            return
        }
        let capture = AVAudioEngine()
        let input = capture.inputNode
        let format = input.outputFormat(forBus: 0)
        let rate = format.sampleRate
        guard rate >= 16000 && format.channelCount > 0 && format.commonFormat == .pcmFormatFloat32
        else {
            fail("Choose an available input in Sound settings.")
            return
        }
        generation += 1
        let id = generation
        pcm.removeAll(keepingCapacity: true)
        resetPhrase()
        noise = 0.0008
        tail.removeAll()
        engine = capture
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            guard let data = buffer.floatChannelData?[0] else { return }
            let stride = Int(buffer.stride)
            let length = Int(buffer.frameLength)
            let ratio = rate / 16000
            let count = Int(Double(length) / ratio)
            guard count > 0 else { return }
            var block = [Int16](repeating: 0, count: count)
            for i in 0..<count {
                let a = Int(Double(i) * ratio)
                let b = min(length, Int(Double(i + 1) * ratio))
                var sum: Float = 0
                for j in a..<b { sum += data[j * stride] }
                let v = max(-1, min(1, sum / Float(max(1, b - a))))
                block[i] = Int16(v * 32767)
            }
            DispatchQueue.main.async {
                guard let self, self.generation == id else { return }
                self.feed(block)
            }
        }
        do {
            capture.prepare()
            try capture.start()
            changed()
        } catch { fail("Cannot start the microphone. Check Sound settings.") }
    }
    // Engine callbacks can batch many milliseconds of audio. Measure individual
    // syllables in 20 ms windows regardless of the input device's buffer size.
    func feed(_ block: [Int16]) {
        tail.append(contentsOf: block)
        var offset = 0
        let id = generation
        while offset + 320 <= tail.count {
            let window = tail[offset..<(offset + 320)]
            let energy = window.reduce(Float(0)) {
                let v = Float($1) / 32768
                return $0 + v * v
            }
            receive(window.withUnsafeBytes { Data($0) }, sqrt(energy / 320))
            if generation != id { return }
            offset += 320
        }
        tail.removeFirst(offset)
    }
    func receive(_ chunk: Data, _ rms: Float) {
        let count = chunk.count / 2
        samples += count
        pcm.append(chunk)
        level(min(1, CGFloat(sqrt(rms * 24))))
        let threshold = loud ? max(0.0011, noise * 1.55) : max(0.0016, noise * 2.35)
        if rms > threshold {
            if candidate != 0 {
                discard()
                candidate = 0
            }
            silent = 0
            speech += count
            peak = max(peak, rms)
            floor = min(floor, rms)
            // A steady fan already running at startup is a poor speech candidate.
            if !loud && speech >= 1600 {
                if peak > floor * 1.18 || peak >= 0.025 {
                    loud = true
                    changed()
                } else if speech >= 3520 {
                    noise = floor
                    speech = 0
                    peak = 0
                    floor = 1
                }
            }
            if loud && speech >= 3200 && !announced {
                announced = true
                began()
            }
        } else {
            silent += count
            if !loud && speech == 0 { noise = min(0.013, noise * 0.96 + rms * 0.04) }
            if !loud && silent >= 3200 {
                speech = 0
                peak = 0
                floor = 1
            }
        }
        if !loud && !held && pcm.count > 24000 { pcm.removeFirst(pcm.count - 24000) }
        if loud && !held {
            pause(min(1, CGFloat(silent) / CGFloat(endpoint)))
            if handsFree && candidate == 0 && silent >= 3840 && pcm.count >= 9600 {
                // Start dictation during the pause. Any new speech invalidates this result.
                ticket += 1
                candidate = ticket
                lastPreview = speech
                preview(wave(pcm), ticket)
            } else if handsFree && silent == 0 && speech - lastPreview >= 24000 {
                ticket += 1
                lastPreview = speech
                preview(wave(pcm), ticket)
            }
        }
        if loud && !held && silent >= endpoint {
            finish()
        } else if pcm.count >= 924000 {
            finish()
        } else if !loud && samples > 16000 * 90 {
            fail("Voice paused after 90 seconds of silence.")
        }
    }
    func stop() {
        generation += 1
        if let e = engine {
            e.stop()
            e.inputNode.removeTap(onBus: 0)
        }
        engine = nil
        discard()
        resetPhrase()
        finalTicket = 0
        pcm = Data()
        tail.removeAll()
        level(0)
        changed()
    }
    func fail(_ text: String) {
        handsFree = false
        held = false
        stop()
        denied(text)
    }
    func receiveSample(_ data: Data) {
        guard !listening, data.count > 44 else { return }
        pcm = Data(data.suffix(from: 44))
        if let marker = data.range(of: Data("data".utf8)), marker.upperBound + 4 < data.count {
            pcm = Data(data[(marker.upperBound + 4)...])
        }
        finish()
    }
    func finish() {
        if held || !handsFree {
            tail.withUnsafeBytes { pcm.append(contentsOf: $0) }
            tail.removeAll()
        }
        let data = pcm
        if handsFree && loud && !announced { began() }
        finalTicket = candidate
        if handsFree && !held { resetPhrase() } else { stop() }
        if data.count < 9600 {
            fail("Hold a little longer or click to start voice.")
            return
        }
        clip(wave(data))
        finalTicket = 0
    }
    private func wave(_ data: Data) -> Data {
        var wav = Data()
        func tag(_ s: String) { wav.append(contentsOf: s.utf8) }
        func int<T: FixedWidthInteger>(_ v: T) {
            var x = v.littleEndian
            withUnsafeBytes(of: &x) { wav.append(contentsOf: $0) }
        }
        tag("RIFF")
        int(UInt32(36 + data.count))
        tag("WAVEfmt ")
        int(UInt32(16))
        int(UInt16(1))
        int(UInt16(1))
        int(UInt32(16000))
        int(UInt32(32000))
        int(UInt16(2))
        int(UInt16(16))
        tag("data")
        int(UInt32(data.count))
        wav.append(data)
        return wav
    }
}

extension Voice {
    // Short toolbar text. The full reason and what was heard stay in the title popover.
    static func notice(_ error: String, _ stage: String) -> String {
        let messages = [
            ("No speech", "No speech"), ("No voice", "Too quiet"), ("No exact match", "No match"),
            ("Several items", "Many matches"), ("No unique", "App not found"),
            ("Try naming", "Unclear task"),
            ("Stopped", "Stopped"), ("Cancelled", "Cancelled"), ("Timed out", "Timed out"),
            ("Codex timed out", "Timed out"), ("Codex is offline", "Offline"),
            ("Codex usage", "Usage limit"),
            ("Sign in", "Sign in"), ("Unlock", "Unlock phone"), ("Connection lost", "Check USB"),
            ("Another command", "Phone busy"), ("No new controls", "No match"),
            ("Please give the exact", "Check wording"), ("Account or credential", "Secure screen"),
            ("Account actions", "Account button"), ("Account and credential", "Account request"),
        ]
        if let match = messages.first(where: { error.hasPrefix($0.0) }) { return match.1 }
        switch stage {
        case "Transcribing": return "Dictation failed"
        case "Planning", "Thinking": return "Plan failed"
        case "Finding app": return "App not found"
        case "Waiting": return "Wait failed"
        default: return "Check phone"
        }
    }
}
