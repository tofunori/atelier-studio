import SwiftUI
import ImageIO

enum PhotoImport {
    static func artifact(data: Data) throws -> GalleryArtifact {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2048
              ] as CFDictionary),
              let jpeg = UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.88) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return GalleryArtifact(name: "Photo-\(UUID().uuidString.prefix(8)).jpg", data: jpeg, size: jpeg.count)
    }
}

/// What goes with a message being written. A touch shows it, the cross takes it out.
struct AttachmentStrip: View {
    let files: [GalleryArtifact]
    let gallery: GalleryModel
    var open: ((GalleryArtifact) -> Void)? = nil
    let remove: (GalleryArtifact) -> Void
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(files) { item in
                    Button { open?(item) } label: { AttachmentTile(item: item, gallery: gallery) }
                        .buttonStyle(.plain).allowsHitTesting(open != nil).accessibilityLabel(item.name)
                        .overlay(alignment: .topTrailing) {
                            Button { remove(item) } label: {
                                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(AtelierTheme.text)
                                    .frame(width: 22, height: 22).background(AtelierTheme.controlStrong, in: Circle())
                                    .padding(5).frame(width: 44, height: 44, alignment: .topTrailing).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityLabel("Retirer " + item.name)
                        }
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}

private struct AttachmentTile: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    var body: some View {
        if item.isImage {
            FileTile(item: item, gallery: gallery, width: 92, height: 66, corner: 12)
                .overlay { if let region = item.annotationRegion { RegionFrame(region: region).padding(1) } }
        } else {
            VStack(alignment: .leading, spacing: 2) {
                Image(systemName: item.symbol).font(.system(size: 15)).foregroundStyle(AtelierTheme.secondaryText)
                Text(item.name).font(.footnote).foregroundStyle(AtelierTheme.text).lineLimit(2).multilineTextAlignment(.leading).truncationMode(.middle)
            }
            .padding(.leading, 11).padding(.trailing, 26).padding(.vertical, 8)
            .frame(width: 148, height: 66, alignment: .topLeading)
            .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }
}

/// The zone of a figure a message is about, laid over the picture.
private struct RegionFrame: View {
    let region: FigureRegion
    var body: some View {
        GeometryReader { geometry in
            RoundedRectangle(cornerRadius: 3).stroke(AtelierTheme.accent, lineWidth: 2)
                .frame(width: region.width * geometry.size.width, height: region.height * geometry.size.height)
                .offset(x: region.x * geometry.size.width, y: region.y * geometry.size.height)
        }
        .allowsHitTesting(false)
    }
}

struct ChatAttachmentBar: View {
    let workspace: WorkspaceModel
    var body: some View {
        AttachmentStrip(files: workspace.chat.attachments, gallery: workspace.gallery) { item in
            Task {
                do { try workspace.openArtifact(item, data: await workspace.gallery.contents(item)) }
                catch { workspace.chat.error = error.localizedDescription }
            }
        } remove: { item in workspace.chat.attachments.removeAll { $0.id == item.id } }
        .disabled(workspace.chat.sending)
    }
}

/// The files of a message already sent, over its bubble.
struct ChatHistoryFiles: View {
    let items: [GalleryArtifact]
    let workspace: WorkspaceModel
    @State private var opening: UUID?
    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(items) { item in
                Button {
                    opening = item.id
                    Task {
                        defer { opening = nil }
                        do { try workspace.openArtifact(item, data: await workspace.gallery.contents(item)) }
                        catch { workspace.chat.error = "\(item.name) ne s’ouvre pas. " + error.localizedDescription }
                    }
                } label: {
                    ChatAttachmentPreview(item: item, gallery: workspace.gallery)
                        .overlay { if opening == item.id { WorkRing().padding(12).background(AtelierTheme.card, in: Circle()) } }
                }
                .buttonStyle(.plain).disabled(opening != nil).accessibilityLabel("Ouvrir " + item.name)
            }
        }
    }
}

/// Image decoding stays off the main actor; filenames are only needed for documents or failed previews.
private struct ChatAttachmentPreview: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    @State private var decoded: UIImage?
    @State private var failed = false
    /// Its size depends on it: known at once, the messages below do not move.
    private var image: UIImage? { decoded ?? DecodedPictures.shared.picture(item.contentKey) }
    private var size: CGSize {
        let ratio = image.map { $0.size.width / max(1, $0.size.height) } ?? 1.5
        let width = min(220, 300 * ratio)
        return CGSize(width: width, height: width / ratio)
    }
    var body: some View {
        Group {
            if item.isImage && !failed {
                ZStack {
                    AtelierTheme.control
                    if let image {
                        Image(uiImage: image).resizable().scaledToFit()
                            .overlay { if let region = item.annotationRegion { RegionFrame(region: region) } }
                    }
                }
                .frame(width: size.width, height: size.height)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .shadow(color: AtelierTheme.shadow, radius: 5, y: 1)
            } else {
                HStack(spacing: 10) {
                    Image(systemName: item.symbol).font(.system(size: 17)).foregroundStyle(AtelierTheme.secondaryText)
                    Text(item.name).font(.subheadline).foregroundStyle(AtelierTheme.text).lineLimit(1).truncationMode(.middle)
                }
                .padding(.horizontal, 14).frame(minHeight: 44).frame(maxWidth: 260, alignment: .trailing).fixedSize(horizontal: false, vertical: true)
                .background(AtelierTheme.control, in: Capsule())
            }
        }
        .task(id: "\(item.id):\(gallery.connectionRevision)") {
            guard item.isImage else { return }
            decoded = nil; failed = false
            if let known = image { decoded = known; return }
            do {
                let data = try await gallery.contents(item)
                let rendered = await ArtifactPreviewRenderer.shared.render(data, pdf: false, maxPixelSize: 900)
                guard !Task.isCancelled else { return }
                DecodedPictures.shared.keep(rendered, for: item.contentKey)
                decoded = rendered; failed = rendered == nil
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}
