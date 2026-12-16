import Foundation

typealias Object = [String: Any]

final class Bridge {
    let task = Process(), input = Pipe(), output = Pipe()
    var received: (Object) -> Void = { _ in }
    var ended: () -> Void = {}
    private let frameLock = NSLock()
    private var newest: Data?
    // When the panel is dragged or macOS delays painting, display only the
    // freshest frame. Control replies always stay in order on the main queue.
    private func enqueueFrame(_ data: Data) {
        frameLock.lock()
        let scheduled = newest != nil
        newest = data
        frameLock.unlock()
        if scheduled { return }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.frameLock.lock()
            let image = self.newest
            self.newest = nil
            self.frameLock.unlock()
            if let image { self.received(["image": image]) }
        }
    }
    private let writes = DispatchQueue(label: "iPhoneUse.input")
    func start() throws {
        guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
        let configured = try String(
            contentsOf: resources.appendingPathComponent("runtime-paths"), encoding: .utf8)
        let paths =
            configured.split(separator: "\n").map(String.init) + [
                "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
            ]
        guard
            let node = paths.map({ $0 + "/node" }).first(
                where: FileManager.default.isExecutableFile(atPath:))
        else { throw CocoaError(.fileNoSuchFile) }
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = [resources.appendingPathComponent("bridge.js").path]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = paths.joined(separator: ":")
        env.removeValue(forKey: "NODE_OPTIONS")
        env.removeValue(forKey: "NODE_DEBUG")
        task.environment = env
        task.currentDirectoryURL = resources
        task.standardInput = input
        task.standardOutput = output
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.ended() } }
        try task.run()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            self.readMessages(self.output.fileHandleForReading)
        }
    }
    func readMessages(_ file: FileHandle) {
        var partial = Data()
        // The worker lives until Quit. Drain Foundation's temporary pipe,
        // JSON and base64 objects on every read, even for incomplete frames.
        while autoreleasepool(invoking: { () -> Bool in
            let bytes = file.availableData
            guard !bytes.isEmpty else { return false }
            var start = bytes.startIndex
            while let end = bytes[start...].firstIndex(of: 10) {
                partial.append(bytes[start..<end])
                if let json = try? JSONSerialization.jsonObject(with: partial) as? Object {
                    if let b64 = json["frame"] as? String, let data = Data(base64Encoded: b64) {
                        self.enqueueFrame(data)
                    } else {
                        DispatchQueue.main.async { self.received(json) }
                    }
                }
                partial.removeAll(keepingCapacity: true)
                start = bytes.index(after: end)
            }
            partial.append(bytes[start...])
            if partial.count > 12_000_000 { partial.removeAll() }
            return true
        }) {}
    }
    func send(_ method: String, _ params: Object = [:], _ id: Int = 0) {
        guard task.isRunning else { return }
        writes.async { [weak self] in
            guard let self, self.task.isRunning,
                var bytes = try? JSONSerialization.data(withJSONObject: [
                    "id": id, "method": method, "params": params,
                ])
            else { return }
            bytes.append(10)
            try? self.input.fileHandleForWriting.write(contentsOf: bytes)
        }
    }
}
