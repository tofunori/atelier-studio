import Foundation

/// The dates the Mac writes, « 2026-12-29T14:17:05.123Z ». A list of chats
/// holds hundreds of them and every sort asks for them again: the usual form is
/// read directly, any other one by Foundation.
enum MacDate {
    static func parse(_ text: String) -> Date? {
        if let date = plain(text) { return date }
        return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text))
            ?? (try? Date.ISO8601FormatStyle().parse(text))
    }
    /// The usual form only: in UTC, with or without a fraction of a second.
    static func plain(_ text: String) -> Date? {
        let letters = Array(text.utf8)
        guard letters.count >= 20, letters.count <= 30, letters.last == UInt8(ascii: "Z"),
              letters[4] == UInt8(ascii: "-"), letters[7] == UInt8(ascii: "-"), letters[10] == UInt8(ascii: "T"),
              letters[13] == UInt8(ascii: ":"), letters[16] == UInt8(ascii: ":") else { return nil }
        func number(_ range: Range<Int>) -> Int? {
            var value = 0
            for index in range {
                let digit = Int(letters[index]) - 48
                guard digit >= 0, digit <= 9 else { return nil }
                value = value * 10 + digit
            }
            return value
        }
        guard let year = number(0..<4), let month = number(5..<7), let day = number(8..<10),
              let hour = number(11..<13), let minute = number(14..<16), let second = number(17..<19),
              (1...12).contains(month), day >= 1, day <= length(of: month, in: year),
              hour < 24, minute < 60, second < 60 else { return nil }
        var fraction = 0.0
        if letters.count > 20 {
            guard letters[19] == UInt8(ascii: "."), letters.count > 21, let digits = number(20..<(letters.count - 1)) else { return nil }
            fraction = Double(digits) / pow(10, Double(letters.count - 21))
        }
        let clock = hour * 3_600 + minute * 60 + second
        return Date(timeIntervalSince1970: Double(days(year, month, day) * 86_400 + clock) + fraction)
    }
    private static func leap(_ year: Int) -> Bool { year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) }
    private static func length(of month: Int, in year: Int) -> Int {
        switch month {
        case 2: leap(year) ? 29 : 28
        case 4, 6, 9, 11: 30
        default: 31
        }
    }
    /// Days since 1 January 1970, in years that begin in March: February comes last, with its leap day.
    private static func days(_ year: Int, _ month: Int, _ day: Int) -> Int {
        let years = month > 2 ? year : year - 1
        let months = month > 2 ? month - 3 : month + 9
        let leaps = years / 4 - years / 100 + years / 400
        return years * 365 + leaps + (153 * months + 2) / 5 + day - 1 - 719_468
    }
}

extension Sequence where Element == RemoteChatModel.Thread {
    /// The last one touched first. Each date is worked out once, not at every comparison.
    func newestFirst(_ date: (RemoteChatModel.Thread) -> Date? = { $0.lastActivity }) -> [RemoteChatModel.Thread] {
        let dated = map { (at: date($0) ?? .distantPast, thread: $0) }
        return dated.sorted { ($0.at, $0.thread.id) > ($1.at, $1.thread.id) }.map { $0.thread }
    }
}
