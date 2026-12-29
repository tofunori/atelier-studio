import SwiftUI
import UIKit

/// The figure under the fingers: pinch to look closer, touch to put a point,
/// slide to draw a zone. Once closer, one finger moves the figure and a long
/// press draws.
struct FigureCanvas: UIViewRepresentable {
    let image: UIImage
    let name: String
    var marks: [FigureMark] = []
    var active: UUID?
    /// Room kept free under the figure at rest.
    var reserve: CGFloat = 0
    /// The mark one just drew. `nil`: a picture one only looks at.
    var add: ((CGRect) -> Void)?
    var move: (UUID, CGRect) -> Void = { _, _ in }
    var select: (UUID?) -> Void = { _ in }
    /// Whether the figure is closer than at rest.
    var zoomed: (Bool) -> Void = { _ in }

    func makeUIView(context: Context) -> FigureCanvasView { FigureCanvasView() }
    func updateUIView(_ view: FigureCanvasView, context: Context) {
        view.add = { add?($0) }; view.marking = add != nil; view.move = move; view.select = select; view.zoomed = zoomed
        view.show(image, name: name, reserve: reserve)
        view.marks = marks; view.active = active
        view.redraw()
    }
}

final class FigureCanvasView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    var add: (CGRect) -> Void = { _ in }
    var move: (UUID, CGRect) -> Void = { _, _ in }
    var select: (UUID?) -> Void = { _ in }
    var zoomed: (Bool) -> Void = { _ in }
    var marks: [FigureMark] = []
    var active: UUID?
    var marking = false {
        didSet {
            guard marking != oldValue else { return }
            accessibilityHint = marking ? "Touche pour poser un point, glisse pour entourer une zone." : nil
            accessibilityCustomActions = !marking ? nil : [
                UIAccessibilityCustomAction(name: "Entourer le centre") { [weak self] _ in self?.add(CGRect(x: 0.25, y: 0.25, width: 0.5, height: 0.5)); return true }
            ]
        }
    }

    private let scroll = UIScrollView()
    private let picture = UIImageView()
    private let layerView = UIView()
    private let drawing = UIPanGestureRecognizer()
    private let pressing = UILongPressGestureRecognizer()
    private var reserve: CGFloat = 0
    private var laidOut = CGSize.zero
    private var isCloser = false
    private var settling = false

    private enum Grip { case new, whole(CGRect), corner(CGPoint) }
    private var grip: Grip?
    private var start = CGPoint.zero
    /// The zone as the finger draws it, before the page knows.
    private var draft: (id: UUID?, rect: CGRect)?
    private static let reach: CGFloat = 26

    override init(frame: CGRect) {
        super.init(frame: frame)
        scroll.delegate = self
        scroll.minimumZoomScale = 1; scroll.maximumZoomScale = 8
        scroll.showsVerticalScrollIndicator = false; scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.bouncesZoom = true
        addSubview(scroll); scroll.addSubview(picture)
        layerView.isUserInteractionEnabled = false
        addSubview(layerView)

        let twice = UITapGestureRecognizer(target: self, action: #selector(zoomHere)); twice.numberOfTapsRequired = 2
        let once = UITapGestureRecognizer(target: self, action: #selector(touched)); once.require(toFail: twice)
        drawing.addTarget(self, action: #selector(trace(_:))); drawing.maximumNumberOfTouches = 1; drawing.delegate = self
        pressing.addTarget(self, action: #selector(trace(_:))); pressing.minimumPressDuration = 0.3; pressing.delegate = self
        scroll.panGestureRecognizer.require(toFail: drawing)
        for gesture in [twice, once, drawing, pressing] { addGestureRecognizer(gesture) }

        isAccessibilityElement = true
        accessibilityTraits = .image
    }
    required init?(coder: NSCoder) { nil }

    func show(_ image: UIImage, name: String, reserve: CGFloat) {
        accessibilityLabel = name
        self.reserve = reserve
        guard picture.image !== image else { return }
        let changesShape = picture.image.map { abs($0.size.width * image.size.height - $0.size.height * image.size.width) > 1 } ?? true
        picture.image = image
        // Two versions of one figure keep the place one was looking at.
        if changesShape { laidOut = .zero; scroll.zoomScale = 1; setNeedsLayout() }
    }

    // MARK: Layout

    override func layoutSubviews() {
        super.layoutSubviews()
        scroll.frame = bounds; layerView.frame = bounds
        guard let image = picture.image, bounds.width > 0, bounds.height > 0, image.size.width > 0, image.size.height > 0 else { return }
        if laidOut != bounds.size {
            laidOut = bounds.size
            let zoom = scroll.zoomScale
            settling = true
            scroll.zoomScale = 1
            let room = CGSize(width: bounds.width, height: max(60, bounds.height - reserve))
            let scale = min(room.width / image.size.width, room.height / image.size.height)
            picture.frame = CGRect(x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
            scroll.contentSize = picture.frame.size
            scroll.zoomScale = zoom
            settling = false
        }
        center()
    }
    private func center() {
        let content = picture.frame.size
        let free = bounds.height - (scroll.zoomScale > 1.01 ? 0 : reserve)
        scroll.contentInset = UIEdgeInsets(top: max(0, (free - content.height) / 2), left: max(0, (bounds.width - content.width) / 2), bottom: 0, right: 0)
        redraw()
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        center()
        let closer = scroll.zoomScale > 1.01
        guard closer != isCloser, !settling else { return }
        isCloser = closer
        // The page hears of it after the layout, never during it.
        Task { [weak self] in self?.zoomed(closer) }
    }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { redraw() }

    /// Where the figure is, in this view.
    private var stage: CGRect { scroll.convert(picture.frame, to: self) }
    private func unit(_ point: CGPoint) -> CGPoint {
        let stage = stage
        guard stage.width > 0, stage.height > 0 else { return .zero }
        return CGPoint(x: min(1, max(0, (point.x - stage.minX) / stage.width)), y: min(1, max(0, (point.y - stage.minY) / stage.height)))
    }
    private func place(_ rect: CGRect) -> CGRect {
        let stage = stage
        return CGRect(x: stage.minX + rect.minX * stage.width, y: stage.minY + rect.minY * stage.height, width: rect.width * stage.width, height: rect.height * stage.height)
    }

    // MARK: Gestures

    @objc private func zoomHere(_ gesture: UITapGestureRecognizer) {
        if scroll.zoomScale > 1.01 { scroll.setZoomScale(1, animated: true); return }
        let point = gesture.location(in: picture), side = CGSize(width: bounds.width / 3, height: bounds.height / 3)
        scroll.zoom(to: CGRect(x: point.x - side.width / 2, y: point.y - side.height / 2, width: side.width, height: side.height), animated: true)
    }
    @objc private func touched(_ gesture: UITapGestureRecognizer) {
        guard marking else { return }
        let point = gesture.location(in: self)
        if let mark = mark(at: point) { select(mark.id); return }
        guard stage.insetBy(dx: -8, dy: -8).contains(point) else { select(nil); return }
        add(CGRect(origin: unit(point), size: .zero))
    }
    private func mark(at point: CGPoint) -> FigureMark? {
        let near = marks.filter { badge(of: $0).insetBy(dx: -9, dy: -9).contains(point) }
        if let mark = near.last { return mark }
        return marks.filter { $0.isZone && place($0.rect).contains(point) }.min { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }
    }
    private func held(at point: CGPoint) -> Grip? {
        guard let mark = marks.first(where: { $0.id == active }) else { return nil }
        let rect = place(mark.rect)
        guard mark.isZone else { return badge(of: mark).insetBy(dx: -9, dy: -9).contains(point) ? .whole(mark.rect) : nil }
        let corners = [(rect.minX, rect.minY), (rect.maxX, rect.minY), (rect.minX, rect.maxY), (rect.maxX, rect.maxY)].map { CGPoint(x: $0.0, y: $0.1) }
        // The corner under the finger moves, the opposite one holds.
        if let index = corners.indices.filter({ hypot(corners[$0].x - point.x, corners[$0].y - point.y) < Self.reach })
            .min(by: { hypot(corners[$0].x - point.x, corners[$0].y - point.y) < hypot(corners[$1].x - point.x, corners[$1].y - point.y) }) {
            let held = corners[3 - index]
            return .corner(unit(held))
        }
        return rect.contains(point) ? .whole(mark.rect) : nil
    }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === drawing || gesture === pressing else { return true }
        guard marking else { return false }
        var point = gesture.location(in: self)
        if gesture === drawing {
            let travel = drawing.translation(in: self)
            point.x -= travel.x; point.y -= travel.y
            // The left edge belongs to the gesture that goes back.
            if point.x < 20 { return false }
        }
        guard scroll.pinchGestureRecognizer?.state != .changed, stage.insetBy(dx: -12, dy: -12).contains(point) else { return false }
        if let found = held(at: point) { grip = found; start = point; return true }
        guard gesture === pressing || !isCloser else { return false }
        grip = .new; start = point
        return true
    }
    /// Drawing on the figure wins over « swipe anywhere to go back », except at the edge.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        gesture === drawing && other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer) && other.view.map { !$0.isDescendant(of: self) } == true
    }

    @objc private func trace(_ gesture: UIGestureRecognizer) {
        guard let grip else { return }
        let point = gesture.location(in: self), stage = stage
        switch gesture.state {
        case .began, .changed:
            switch grip {
            case .new: draft = FigureMark.zone(from: CGPoint(x: start.x - stage.minX, y: start.y - stage.minY), to: CGPoint(x: point.x - stage.minX, y: point.y - stage.minY), in: stage.size).map { (nil, $0) }
            case .corner(let held):
                let from = CGPoint(x: held.x * stage.width, y: held.y * stage.height)
                if let rect = FigureMark.zone(from: from, to: CGPoint(x: point.x - stage.minX, y: point.y - stage.minY), in: stage.size) { draft = (active, rect) }
            case .whole(let rect):
                guard stage.width > 0, stage.height > 0 else { return }
                let x = min(1 - rect.width, max(0, rect.minX + (point.x - start.x) / stage.width)), y = min(1 - rect.height, max(0, rect.minY + (point.y - start.y) / stage.height))
                draft = (active, CGRect(x: x, y: y, width: rect.width, height: rect.height))
            }
            redraw()
        case .ended:
            let drawn = draft
            draft = nil; self.grip = nil
            if let drawn { if let id = drawn.id { move(id, drawn.rect) } else { add(drawn.rect) } }
            else if gesture === pressing, case .new = grip { add(CGRect(origin: unit(start), size: .zero)) }
            redraw()
        default:
            draft = nil; self.grip = nil; redraw()
        }
    }

    // MARK: Drawing

    private static let ink = UIColor(white: 0.08, alpha: 1)
    private func badge(of mark: FigureMark) -> CGRect {
        let rect = place(mark.rect), side: CGFloat = 26
        return CGRect(x: rect.minX - side / 2, y: rect.minY - side / 2, width: side, height: side)
    }
    /// Marks keep their size whatever the zoom: they are drawn over the figure, not in it.
    func redraw() {
        guard picture.image != nil, laidOut != .zero else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        layerView.layer.sublayers?.forEach { $0.removeFromSuperlayer() }
        for var mark in marks {
            if let draft, draft.id == mark.id { mark.rect = draft.rect }
            let selected = mark.id == active
            if mark.isZone { zone(place(mark.rect), handles: selected) }
            if !(mark.isZone && selected) { number(mark) }
        }
        if let draft, draft.id == nil { zone(place(draft.rect), handles: true) }
    }
    private func zone(_ rect: CGRect, handles: Bool) {
        // Ink with a light edge: it reads on a white figure as on a dark one.
        for (color, width) in [(UIColor.white.withAlphaComponent(0.9), 4.0), (Self.ink, 2.0)] {
            let line = CAShapeLayer()
            line.path = UIBezierPath(rect: rect).cgPath
            line.fillColor = width == 2 ? Self.ink.withAlphaComponent(0.06).cgColor : nil
            line.strokeColor = color.cgColor; line.lineWidth = width
            layerView.layer.addSublayer(line)
        }
        guard handles else { return }
        for (x, y) in [(rect.minX, rect.minY), (rect.maxX, rect.minY), (rect.minX, rect.maxY), (rect.maxX, rect.maxY)] {
            layerView.layer.addSublayer(dot(CGRect(x: x - 7, y: y - 7, width: 14, height: 14)))
        }
    }
    private func dot(_ rect: CGRect) -> CAShapeLayer {
        let disc = CAShapeLayer()
        disc.path = UIBezierPath(ovalIn: rect).cgPath
        disc.fillColor = Self.ink.cgColor; disc.strokeColor = UIColor.white.cgColor; disc.lineWidth = 2
        disc.shadowColor = UIColor.black.cgColor; disc.shadowOpacity = 0.25; disc.shadowRadius = 3; disc.shadowOffset = CGSize(width: 0, height: 1)
        return disc
    }
    private func number(_ mark: FigureMark) {
        let rect = badge(of: mark), disc = dot(rect)
        let text = CATextLayer()
        text.string = "\(mark.number)"
        text.font = UIFont.systemFont(ofSize: 13, weight: .semibold); text.fontSize = 13
        text.foregroundColor = UIColor.white.cgColor; text.alignmentMode = .center
        text.contentsScale = max(2, traitCollection.displayScale)
        text.frame = CGRect(x: rect.minX, y: rect.minY + (rect.height - 16) / 2, width: rect.width, height: 16)
        disc.addSublayer(text)
        layerView.layer.addSublayer(disc)
    }
}
