import Foundation

@main struct VoiceInput {
    static func main() throws {
        for name in CommandLine.arguments.dropFirst() {
            let src = try Data(contentsOf: URL(fileURLWithPath: name + ".wav"))
            let start = src.range(of: Data("data".utf8))!.upperBound + 4
            let pcm = Data(src[start...]).withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
            let silence = [Int16](repeating: 0, count: 16000)
            let speech = silence + pcm + silence
            let v = Voice()
            v.handsFree = true
            var draft: [Int: Data] = [:]
            var total = 0
            v.preview = { data, id in draft[id] = data }
            v.clip = { data in
                try! (draft[v.finalTicket] ?? data).write(
                    to: URL(fileURLWithPath: name + "-draft.wav"))
                try! data.write(to: URL(fileURLWithPath: name + "-full.wav"))
                total += 1
            }
            for i in stride(from: 0, to: speech.count, by: 1024) {
                v.feed(Array(speech[i..<min(i + 1024, speech.count)]))
            }
            print(name, total)
            precondition(total == 1)
        }
    }
}
