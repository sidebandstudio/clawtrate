import Foundation
import Testing

@testable import ClawtrateKit

@Test func aChatDecodesFromTheCoresJSON() throws {
  let json = """
    {"taskKey":"t1","botName":"Juniper","title":"Weekly plan","running":true,"loading":false,
     "items":[{"id":"m1","kind":"sent","text":"Plan my week","time":"9:01 AM","streaming":false},
              {"id":"m2","kind":"reply","text":"Here it is","streaming":true}]}
    """
  let chat = try JSONDecoder().decode(ChatModel.self, from: Data(json.utf8))
  #expect(chat.items.map(\.kind) == [.sent, .reply])
  #expect(chat.items[1].time == nil)
  #expect(chat.running)
}
