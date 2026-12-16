import Foundation

@main struct LayoutCheck {
    static func main() {
        let bounds = NSSize(width: 1440, height: 850)
        for wide in [true, false] {
            let layout = PanelLayout(landscape: wide)
            let size = layout.size(for: 226)
            for proposed in [
                NSSize(width: size.width + 50, height: size.height),
                NSSize(width: size.width, height: size.height + 75),
            ] {
                let resized = layout.resize(from: size, to: proposed, in: bounds)
                precondition(resized.width > size.width && resized.height > size.height)
                let preview = NSSize(width: resized.width - 10, height: resized.height - 58)
                let device =
                    wide ? NSSize(width: 956, height: 440) : NSSize(width: 440, height: 956)
                precondition(
                    abs(preview.width / preview.height - device.width / device.height) < 0.005)
                let center = NSPoint(x: preview.width / 2, y: preview.height / 2)
                let point = PanelLayout.devicePoint(center, preview: preview, device: device)
                precondition(point.x == Int(device.width) / 2 && point.y == Int(device.height) / 2)
                let corner = PanelLayout.devicePoint(
                    NSPoint(x: preview.width, y: 0), preview: preview, device: device)
                precondition(
                    corner.x == Int(device.width) - 1 && corner.y == Int(device.height) - 1)
            }
            let large = layout.fit(3000, in: bounds)
            precondition(large.width <= bounds.width && large.height <= bounds.height)
        }
        print("Portrait and landscape resizing and input mapping passed.")
    }
}
