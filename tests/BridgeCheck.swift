import Darwin
import Foundation

@main struct BridgeCheck {
    static func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(
            MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.stride)
        let result = withUnsafeMutablePointer(to: &info) { p in
            p.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        precondition(result == KERN_SUCCESS)
        return info.phys_footprint
    }
    static func main() {
        let pipe = Pipe()
        let bridge = Bridge()
        let payload = Data(repeating: 42, count: 65536).base64EncodedString()
        let line = Data(("{\"frame\":\"" + payload + "\"}\n").utf8)
        DispatchQueue.global().async {
            for _ in 0..<512 { pipe.fileHandleForWriting.write(line) }
            pipe.fileHandleForWriting.closeFile()
        }
        // Hold the main queue while streaming. Only one pending frame can survive.
        let start = footprint()
        bridge.readMessages(pipe.fileHandleForReading)
        let delta = (Int64(footprint()) - Int64(start)) / 1_048_576
        print("512 synthetic frames, footprint growth: \(delta) MiB")
        if delta > 32 { exit(1) }
        var seen = 0
        bridge.received = { obj in
            precondition((obj["image"] as? Data)?.count == 65536)
            seen += 1
        }
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        precondition(seen == 1)
    }
}
