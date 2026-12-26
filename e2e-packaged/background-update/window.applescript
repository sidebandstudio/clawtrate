-- Reads and presses the app's window through System Events, for the background update check
-- (check.ts). Run on GitHub's Macs only:
--
--   osascript window.applescript <pid> read
--   osascript window.applescript <pid> press <label> is|starts
--   osascript window.applescript <pid> reveal
--
-- `read` gives one line for each thing in the window that has words or could be a question: its
-- role, its subrole and its words, with tabs between them. `press` presses the first button of that
-- name and says "ok", or "none" when there is none. `reveal` asks an app opened without
-- --force-renderer-accessibility for its page's own elements.

on flat(valueText)
  set saved to AppleScript's text item delimiters
  set AppleScript's text item delimiters to {tab, linefeed, return}
  set parts to text items of valueText
  set AppleScript's text item delimiters to " "
  set clean to parts as text
  set AppleScript's text item delimiters to saved
  return clean
end flat

on attr(el, attrName)
  tell application "System Events"
    try
      set found to value of attribute attrName of el
      if found is missing value then return ""
      return found as text
    on error
      return ""
    end try
  end tell
end attr

on labelOf(el, roleName)
  if roleName is "AXStaticText" then
    set found to my attr(el, "AXValue")
    if found is not "" then return found
  end if
  repeat with field in {"AXTitle", "AXDescription", "AXPlaceholderValue"}
    set found to my attr(el, contents of field)
    if found is not "" then return found
  end repeat
  return ""
end labelOf

-- Every element under `el`, child by child: a page's whole contents can't always be read at once.
on walked(el, depth)
  set found to {el}
  if depth > 60 then return found
  tell application "System Events"
    try
      set kids to UI elements of el
    on error
      set kids to {}
    end try
  end tell
  repeat with kid in kids
    set found to found & my walked(contents of kid, depth + 1)
  end repeat
  return found
end walked

on elementsOf(appWindow)
  tell application "System Events"
    try
      return {appWindow} & (entire contents of appWindow)
    end try
  end tell
  return my walked(appWindow, 0)
end elementsOf

on run argv
  set pid to item 1 of argv as integer
  set mode to item 2 of argv
  tell application "System Events"
    set matches to application processes whose unix id is pid
    if (count of matches) is 0 then error "The app isn't running."
    set appProcess to item 1 of matches
    if mode is "reveal" then
      repeat with attrName in {"AXManualAccessibility", "AXEnhancedUserInterface"}
        try
          set value of attribute (contents of attrName) of appProcess to true
        end try
      end repeat
      return "ok"
    end if
    set found to windows of appProcess
  end tell
  if (count of found) is 0 then
    if mode is "press" then return "none"
    return ""
  end if
  set output to ""
  repeat with appWindow in found
    repeat with each in my elementsOf(contents of appWindow)
      set el to contents of each
      set roleName to my attr(el, "AXRole")
      if mode is "press" then
        if roleName is in {"AXButton", "AXPopUpButton", "AXMenuButton", "AXLink", "AXCheckBox"} then
          set labelText to my flat(my labelOf(el, roleName))
          set wanted to item 3 of argv
          if labelText is wanted or (item 4 of argv is "starts" and labelText starts with wanted) then
            tell application "System Events" to perform action "AXPress" of el
            return "ok"
          end if
        end if
      else if roleName is in {"AXWindow", "AXSheet", "AXDialog", "AXWebArea", "AXHeading", "AXStaticText", "AXButton", "AXPopUpButton", "AXMenuButton", "AXLink", "AXCheckBox", "AXTextField", "AXTextArea", "AXGroup"} then
        set subroleName to my attr(el, "AXSubrole")
        if roleName is not "AXGroup" or subroleName contains "Dialog" then
          set output to output & roleName & tab & subroleName & tab & my flat(my labelOf(el, roleName)) & linefeed
        end if
      end if
    end repeat
  end repeat
  if mode is "press" then return "none"
  return output
end run
