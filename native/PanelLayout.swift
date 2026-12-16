import Foundation

// Only the preview scales. Keep the toolbar and inset at their native point sizes.
struct PanelLayout {
    static let defaultWidth: CGFloat = 226
    static let inset: CGFloat = 5
    static let toolbarHeight: CGFloat = 48
    let landscape: Bool
    let ratio: CGFloat

    init(landscape: Bool, ratio: CGFloat = 956.0 / 440.0) {
        self.landscape = landscape
        self.ratio = ratio
    }

    func size(for shortSide: CGFloat) -> NSSize {
        let longSide = (shortSide * ratio).rounded()
        let width = landscape ? longSide : shortSide
        let height = landscape ? shortSide : longSide
        return NSSize(
            width: width + 2 * Self.inset, height: height + 2 * Self.inset + Self.toolbarHeight)
    }

    func shortSide(of size: NSSize) -> CGFloat {
        landscape ? size.height - 2 * Self.inset - Self.toolbarHeight : size.width - 2 * Self.inset
    }

    func fit(_ requested: CGFloat, in bounds: NSSize) -> NSSize {
        let availableWidth = bounds.width - 2 * Self.inset
        let availableHeight = bounds.height - 2 * Self.inset - Self.toolbarHeight
        let limit =
            landscape
            ? min(availableWidth / ratio, availableHeight)
            : min(availableWidth, availableHeight / ratio)
        return size(for: min(max(196, requested.rounded()), limit.rounded(.down)))
    }

    func resize(from current: NSSize, to proposed: NSSize, in bounds: NSSize) -> NSSize {
        let dx = proposed.width - current.width
        let dy = proposed.height - current.height
        let delta = abs(dx) >= abs(dy) ? dx / (landscape ? ratio : 1) : dy / (landscape ? 1 : ratio)
        return fit(shortSide(of: current) + delta, in: bounds)
    }

    static func devicePoint(_ point: NSPoint, preview: NSSize, device: NSSize) -> (x: Int, y: Int) {
        let x = point.x / preview.width * device.width
        let y = (1 - point.y / preview.height) * device.height
        return (
            max(0, min(Int(device.width) - 1, Int(x))), max(0, min(Int(device.height) - 1, Int(y)))
        )
    }
}
