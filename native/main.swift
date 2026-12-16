import AppKit

let application = NSApplication.shared
let delegate = App()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
