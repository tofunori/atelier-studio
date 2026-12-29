import Foundation

/// The private network between the phone and the Mac. iOS does not say whether
/// Tailscale is on, but its tunnel then carries an address of its own range.
enum Tailnet {
    struct Interface { let name: String; let address: UInt32 }

    /// 100.64.0.0/10. Some carriers use it too: only a tunnel counts below.
    static func holds(_ address: UInt32) -> Bool { address >> 22 == 100 << 2 | 1 }
    static func holds(host: String) -> Bool {
        let host = host.lowercased(), parts = host.split(separator: ".", omittingEmptySubsequences: false)
        if host.hasSuffix(".ts.net") { return true }
        let bytes = parts.compactMap { UInt8($0) }
        guard parts.count == 4, bytes.count == 4 else { return false }
        return holds(bytes.reduce(0) { $0 << 8 | UInt32($1) })
    }
    /// True only when it is sure: this Mac is reached through Tailscale, and the
    /// device has no Tailscale tunnel.
    static func isOff(for host: String?, interfaces: [Interface]? = Tailnet.interfaces()) -> Bool {
        guard let host, holds(host: host), let interfaces else { return false }
        return !interfaces.contains { $0.name.hasPrefix("utun") && holds($0.address) }
    }
    static func interfaces() -> [Interface]? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let head = list else { return nil }
        defer { freeifaddrs(list) }
        var found: [Interface] = []
        for entry in sequence(first: head, next: { $0.pointee.ifa_next }) {
            guard let address = entry.pointee.ifa_addr, address.pointee.sa_family == sa_family_t(AF_INET) else { continue }
            let value = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            found.append(Interface(name: String(cString: entry.pointee.ifa_name), address: value))
        }
        return found
    }
}
