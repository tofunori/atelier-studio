import XCTest
@testable import AtelierUI

@MainActor final class ChatRowsTests: XCTestCase {
    private func row(_ id: String, _ kind: String, _ text: String = "", turn: String = "t", detail: [String: String]? = nil, tool: String = "", status: String = "completed", changes: [RemoteFileChange] = []) -> RemoteChatModel.Row {
        var row = RemoteChatModel.Row(id: id, kind: kind, text: text, turn: turn)
        row.toolName = tool; row.toolStatus = status; row.toolFields = detail; row.changes = changes
        return row
    }
    private func change(_ id: String, _ path: String, _ before: String, _ after: String) -> RemoteFileChange {
        RemoteFileChange(id: id, path: path, before: before, after: after)
    }

    // MARK: Steps

    func testAStepSaysWhatWasDoneAndKeepsWhatItPrinted() {
        let command = ChatStep(row: row("a", "tool", "Bash", detail: ["command": "python fig3.py", "output": "pente = -0,0031", "durationMs": "18000"], tool: "Bash"), turnRunning: false)
        XCTAssertEqual(command.state, .done)
        XCTAssertTrue(command.opens)
        XCTAssertTrue(command.title.contains("fig3.py"), command.title)
        XCTAssertEqual(command.note, "18 s")
        // A quick step does not say how long it took.
        XCTAssertNil(ChatStep(row: row("b", "tool", "Bash", detail: ["command": "ls", "durationMs": "300"], tool: "Bash"), turnRunning: false).note)
        let failed = ChatStep(row: row("c", "tool", "Bash", detail: ["command": "python fig4.py", "output": "Traceback"], tool: "Bash", status: "failed"), turnRunning: false)
        XCTAssertEqual(failed.state, .failed); XCTAssertEqual(failed.note, "échec")
        XCTAssertEqual(ChatStep(row: row("d", "tool", "Bash", detail: ["command": "sleep 9"], tool: "Bash", status: "in_progress"), turnRunning: true).state, .running)
        XCTAssertEqual(ChatStep(row: row("e", "tool", "", tool: "__compacted"), turnRunning: false).title, "Début du chat résumé")
    }
    func testThoughtsWithoutWordsDoNotOpen() {
        XCTAssertFalse(ChatStep(row: row("a", "thinking", "  \n"), turnRunning: false).opens)
        XCTAssertTrue(ChatStep(row: row("b", "thinking", "Voir le script"), turnRunning: false).opens)
    }
    func testAStepCountsTheLinesItChanged() {
        let step = ChatStep(row: row("a", "edit", "edit", changes: [change("1", "/Users/x/p/fig.py", "a\nb\n", "a\nc\nd\n")]), turnRunning: false)
        XCTAssertEqual(step.title, "Modifié fig.py")
        XCTAssertEqual(step.counts, .init(added: 2, removed: 1))
    }

    // MARK: Changed files

    func testChangedFilesAddUpTheChangesOfOneFile() {
        let files = ChangedFile.make([
            row("a", "edit", "edit", changes: [change("1", "/Users/x/p/fig.py", "a\n", "b\n")]),
            row("b", "text", "Je continue."),
            row("c", "edit", "edit", changes: [change("2", "/Users/x/p/fig.py", "c\n", "c\nd\n"), change("3", "/Users/x/p/notes.md", "", "e\n")]),
            row("d", "edit", "edit", status: "failed", changes: [change("4", "/Users/x/p/perdu.py", "a\n", "b\n")])
        ])
        XCTAssertEqual(files.map(\.name), ["fig.py", "notes.md"])
        XCTAssertEqual(files[0].counts, .init(added: 2, removed: 1))
        XCTAssertEqual(files[0].changes.count, 2)
        XCTAssertFalse(files[0].path.contains("/Users/"), "the home folder of the Mac says nothing on a phone")
    }

    // MARK: Reading

    func testTheQuestionBeingAnsweredIsTheLastOneAboveTheScreen() {
        let rows = [row("q1", "user", "Première ?"), row("r1", "text", "Oui."), row("q2", "user", "Seconde ?"), row("r2", "text", "Non.")]
        XCTAssertEqual(ReadingPlace.question(above: "r2", in: rows), "Seconde ?")
        XCTAssertEqual(ReadingPlace.question(above: "r1", in: rows), "Première ?")
        XCTAssertNil(ReadingPlace.question(above: "q2", in: rows), "a question on screen is not repeated in the bar")
        XCTAssertNil(ReadingPlace.question(above: "absent", in: rows))
    }
    func testThePanelListsTheLatestQuestionFirst() throws {
        let model = RemoteChatModel()
        model.selected = try JSONDecoder().decode(RemoteChatModel.Thread.self, from: Data(#"{"id":"t","title":"T","provider":"claude","status":"idle"}"#.utf8))
        model.rows = [row("q1", "user", "Première ?"), row("r1", "text", "Oui."), row("q2", "user", "Seconde\nligne ?")]
        model.togglePin(model.rows[0])
        let questions = ThisChatSheet.questions(of: model)
        XCTAssertEqual(questions.map(\.text), ["Seconde ligne ?", "Première ?"])
        XCTAssertEqual(questions.map(\.pinned), [false, true])
        model.togglePin(model.rows[0])
        XCTAssertFalse(model.isPinned(model.rows[0]))
    }

    // MARK: A new chat

    func testANewChatStartsWhereTheLastOneWasAndKeepsItsText() throws {
        let workspace = WorkspaceModel()
        workspace.gallery.projects = [.init(projectId: "p1", name: "Un"), .init(projectId: "p2", name: "Deux")]
        workspace.chat.providers = try JSONDecoder().decode([RemoteChatModel.Provider].self, from: Data(#"""
        [{"id":"claude","label":"Claude","models":["grand","petit"],"defaultModel":"grand","efforts":["low"],"ok":true},
         {"id":"codex","label":"Codex","models":["seul"],"defaultModel":"seul","efforts":[],"ok":true}]
        """#.utf8))
        workspace.chat.creationProjectID = "p2"
        workspace.newChat.provider = "claude"
        XCTAssertEqual(workspace.newChatPlan.project, "p2")
        XCTAssertEqual(workspace.newChatPlan.model, "grand")
        workspace.newChat.model = "petit"
        XCTAssertEqual(workspace.newChatPlan.model, "petit")
        // A model of another assistant never follows.
        workspace.newChat.provider = "codex"
        XCTAssertEqual(workspace.newChatPlan.model, "seul")
        // A project gone from the Mac is not asked for.
        workspace.newChat.project = "disparu"
        XCTAssertEqual(workspace.newChatPlan.project, "")
        workspace.newChat.text = "Commencé"
        workspace.startNewChat(text: "Repris", files: [GalleryArtifact(name: "a.png")])
        XCTAssertEqual(workspace.newChat.text, "Repris\n\nCommencé")
        XCTAssertEqual(workspace.newChat.files.map(\.name), ["a.png"])
        XCTAssertTrue(workspace.newChatRequested)
    }
    func testCreatingWithoutTheMacKeepsTheText() async {
        let workspace = WorkspaceModel()
        workspace.newChat.text = "Reste ici"
        do { _ = try await workspace.createNewChat(); XCTFail("no assistant is known") } catch {}
        XCTAssertEqual(workspace.newChat.text, "Reste ici")
        XCTAssertNil(workspace.chat.selected)
    }
}
