print(pastedWords(["Look \u{FFFC}here"], names: []))
print(pastedWords(["Before", "\u{FFFC}", "After"], names: []))
for text in ["https://example.test/a", "file:///a.png", "IMG_1234.HEIC", "Garden", "Garden.png", "\u{FFFC}"] {
  let words = pastedWords([text], names: ["Garden.png"])
  if !words.isEmpty { print(words) }
}
print("done")
