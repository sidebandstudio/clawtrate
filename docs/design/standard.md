# The UI standard

The one list every screen is built and checked against, on the desktop and the iPhone. The other design documents keep their detail; where one disagrees with this list, this list wins and the document is corrected.

## Layout

1. Every screen is laid out on the whole display. Its centre line is the display's centre, and its left and right margins are equal. This holds at every size and posture: a wide window, a narrow window, the iPhone, and iPhone Duo folded, upright and wide.
2. A side of the display is given up only to a rail that has controls in it on that screen. A screen with nothing in the rail takes the whole width.
3. Only the system's clock and connection mark are kept clear of. A row at their height wraps sooner. The screen never shifts to one side.
4. Decoration runs edge to edge.
5. No pane is left blank. A pane with nothing to show says what will appear there, centred in the pane.
6. Inside a card text is left-aligned. A row's value or state sits at its right end on one line; a value that wraps goes under its name, left-aligned. Centred text belongs only to a screen or pane that is centred as a whole.
7. A bot's name never gives way. In a row the tag shrinks and then drops, and then the time, before the name loses a letter. A task's name is cut at its end only when its row is full; its time stays. A name that alone is wider than its place ends in "…" and keeps its whole name in its label and tooltip.

## Buttons

8. A button looks like a button at rest. Its fill shows against the surface it sits on. A button with no fill is allowed in four places: beside a filled or grey button in the same row; in a bar of controls; on a screen centred as a whole, as a lesser choice under its main buttons; and as a small icon beside the value it acts on, such as copy. On a card it never stands alone, and never sits under or beside a sentence of its own colour.
9. One filled button on a card or a screen: the one thing it asks for. The others are grey pills. A link stays a link.
10. A row of settings or of a picker that opens a page ends in a chevron. A tile, and a row in a list of things (bots, tasks, files, results), do not. An action is a word on a button. Words that unfold more in place carry a small chevron that turns, and no fill.
11. A button's wrapped label is centred.

## Fields

27. A field of a form has rounded corners (`--radius-md`), and a button is a pill, so what is typed in never looks like what is pressed. A search field, the message box, the small number and choice fields in a Settings row, a name changed in place, and an answer or note written on a card or a page keep their own shape.

## Cards and rows

12. A page of settings is cards, and so are its sub-pages. A row is a name, at most one grey line, and its value or state at the right. A state that can be well or unwell (connected, signed in, running) is a dot and words. A plain value is words. A switch is its own state. A state that needs a sentence is the row's grey line.
13. Amber means something needs you: a question, an approval, a sign-in that has run out. A triangle means something went wrong or cannot be undone. A state that is merely so takes neither.
14. A card with one row that carries the card's name has no label above it.

<!-- numbered across the sections -->

24. A card of one line is centred on its icon; a card of more lines starts level with the icon's top.

## Words

15. The state first, then what to do. A confirmation is titled by what it asks.
16. A line never repeats its title.
17. The app says only what it can know.
18. No inside words on the first level: no ids, no model paths, none of the gateway's own labels. They live one level down. A model goes by its short name.
19. One name for one thing, everywhere it appears.
20. A card carries one grey sentence, which may wrap on a narrow screen. In a card of steps, the top row and each step may each carry one. A second sentence of explanation sits behind an "i".

<!-- numbered across the sections -->

25. A copyable command wraps only between words: never at a hyphen or inside a word, unless one word alone is longer than the line. Copy copies it exactly.
26. A title never leaves one word alone on its last line. Titles wrap balanced; one that still breaks badly is reworded. Body text wraps pretty, so a short paragraph doesn't end on one word alone either.

## Motion

21. Small motions where a state changes, on transform and opacity only, and still under reduced motion.

## Proof

22. Every change a person can see comes with pictures, dark first: the desktop at 1440 and at phone width; the iPhone app on the regular iPhone and on iPhone Duo folded, upright and wide.
23. The builder checks the pictures against this list before sending them. A break is fixed, or named with its reason.
