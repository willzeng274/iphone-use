import Foundation

@main struct VoiceCheck {
    static func main() throws {
        let v = Voice()
        var clips = 0
        var progress: CGFloat = 0
        v.clip = { data in
            precondition(
                data.count > 9600 && String(data: data.prefix(4), encoding: .ascii) == "RIFF")
            clips += 1
        }
        v.pause = { progress = $0 }
        let block = Data(count: 640)
        for _ in 0..<12 { v.receive(block, 0.12) }
        for _ in 0..<40 { v.receive(block, 0) }
        precondition(clips == 0 && progress > 0.95)
        v.receive(block, 0.12)
        precondition(progress == 0)
        for _ in 0..<41 { v.receive(block, 0) }
        precondition(clips == 1)
        let hold = Voice()
        hold.held = true
        hold.clip = { _ in clips += 1 }
        for _ in 0..<12 { hold.receive(block, 0.12) }
        for _ in 0..<95 { hold.receive(block, 0) }
        precondition(clips == 1)
        hold.finish()
        precondition(clips == 2)
        let continuous = Voice()
        var draft = 0
        var starts = 0
        var finals = [Int]()
        continuous.handsFree = true
        continuous.preview = { _, id in draft = id }
        continuous.discard = { draft = 0 }
        continuous.began = { starts += 1 }
        continuous.clip = { _ in finals.append(continuous.finalTicket) }
        for _ in 0..<12 { continuous.receive(block, 0.12) }
        for _ in 0..<12 { continuous.receive(block, 0) }
        precondition(draft > 0 && finals.isEmpty)
        continuous.receive(block, 0.12)
        precondition(draft == 0)
        for _ in 0..<41 { continuous.receive(block, 0) }
        precondition(finals == [2])
        for _ in 0..<14 { continuous.receive(block, 0.12) }
        for _ in 0..<41 { continuous.receive(block, 0) }
        precondition(starts == 2 && finals == [2, 3])
        print("Speculative dictation, cancellation and continuous capture passed.")
        let retry = Voice()
        retry.handsFree = true
        retry.stop()  // Capture stops while processing the current utterance.
        precondition(retry.shouldResume(ready: true, blocked: false))
        precondition(!retry.shouldResume(ready: false, blocked: false))
        precondition(!retry.shouldResume(ready: true, blocked: true))
        retry.handsFree = false
        precondition(!retry.shouldResume(ready: true, blocked: false))
        print("Hands-free recovery, explicit stop and disconnect passed.")
        print("Pause detection, reset on speech, and held mode passed.")
        let quiet = Voice()
        quiet.handsFree = true
        var heard = 0
        var interruptions = 0
        quiet.began = { interruptions += 1 }
        quiet.clip = { _ in heard += 1 }
        for _ in 0..<65 { quiet.receive(block, 0.003) }
        for _ in 0..<60 { quiet.receive(block, 0) }
        for _ in 0..<3 { quiet.receive(block, 0.14) }
        for _ in 0..<60 { quiet.receive(block, 0) }
        precondition(heard == 0 && interruptions == 0)
        for _ in 0..<2 {
            for i in 0..<13 { quiet.receive(block, i % 2 == 0 ? 0.0021 : 0.003) }
            for _ in 0..<36 { quiet.receive(block, 0) }
        }
        precondition(heard == 0 && interruptions == 1)
        for _ in 0..<9 { quiet.receive(block, 0) }
        precondition(heard == 1 && interruptions == 1)
        let wav = try Data(contentsOf: URL(fileURLWithPath: "tests/sample.wav"))
        let offset = wav.range(of: Data("data".utf8))!.upperBound + 4
        let samples = Data(wav[offset...]).withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        let silence = [Int16](repeating: 0, count: 16000)
        for gain in [1.0, 0.2, 0.1, 0.05, 0.025, 0.0125] {
            let audio = silence + samples.map { Int16(Double($0) * gain) } + silence
            var n = 0
            let mic = Voice()
            mic.handsFree = true
            mic.clip = { _ in n += 1 }
            for i in stride(from: 0, to: audio.count, by: 1600) {
                mic.feed(Array(audio[i..<min(i + 1600, audio.count)]))
            }
            precondition(n == 1)
        }
        precondition(Voice.notice("No speech detected.", "Transcribing") == "No speech")
        precondition(Voice.notice("Incomplete plan.", "Planning") == "Plan failed")
        precondition(Voice.notice("No exact match on screen.", "Checking screen") == "No match")
        print(
            "Quiet speech, background, short impact, 720 ms pause, six volumes and failure labels passed."
        )
    }
}
