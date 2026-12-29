import SwiftUI

struct ThinkingEffortLevel {
    let label: String
    let value: Double?
    init(_ effort: String) {
        switch effort.lowercased() {
        case "none": label = "Aucun"; value = 0
        case "minimal": label = "Min."; value = 0.08
        case "low": label = "Faible"; value = 0.2
        case "medium": label = "Moyen"; value = 0.45
        case "high": label = "Élevé"; value = 0.7
        case "xhigh": label = "Très élevé"; value = 0.85
        case "max": label = "Max"; value = 0.95
        case "ultra": label = "Ultra"; value = 1
        // Beyond the scale: the greatest effort, with several agents at work.
        case Self.ultracode: label = "Ultracode"; value = nil
        case "", "auto": label = "Auto"; value = nil
        default: label = effort; value = nil
        }
    }
    static let ultracode = "ultracode"
    /// From the least to the most. What the app does not know comes after, as given.
    static func sorted(_ efforts: [String]) -> [String] {
        efforts.filter { !$0.isEmpty && $0 != "auto" }.enumerated().sorted { left, right in
            let ranks = (rank(left.element), rank(right.element))
            return ranks.0 == ranks.1 ? left.offset < right.offset : ranks.0 < ranks.1
        }.map(\.element)
    }
    private static func rank(_ effort: String) -> Double {
        effort == ultracode ? 3 : ThinkingEffortLevel(effort).value ?? 2
    }
}
