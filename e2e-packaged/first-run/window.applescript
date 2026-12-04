-- System Events reads and presses both Chromium's accessible controls and macOS sheets.
use framework "AppKit"
use scripting additions

-- The app in front as the system defines it (the workspace's frontmost application), not as
-- System Events' process list has it: that list was seen to name another app while this one was
-- active, its window key.
on frontPid()
  return (current application's NSWorkspace's sharedWorkspace()'s frontmostApplication()'s processIdentifier()) as integer
end frontPid
on flat(valueText)
  set saved to AppleScript's text item delimiters
  set AppleScript's text item delimiters to " "
  set parts to paragraphs of valueText
  set clean to parts as text
  set AppleScript's text item delimiters to saved
  return clean
end flat

on labelOf(itemRef, roleName)
  tell application "System Events"
    if roleName is in {"AXStaticText", "AXHeading"} then
      try
        set visibleLabel to value of itemRef as text
        if visibleLabel is not "" and visibleLabel is not "missing value" then return visibleLabel
      end try
    end if
    repeat with field in {"AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp"}
      try
        set visibleLabel to value of attribute (contents of field) of itemRef as text
        if visibleLabel is not "" and visibleLabel is not "missing value" then return visibleLabel
      end try
    end repeat
    try
      set visibleLabel to name of itemRef as text
      if visibleLabel is not "missing value" then return visibleLabel
    end try
    return ""
  end tell
end labelOf

-- macOS permission and developer tools prompts belong to their own processes.
on systemDialogs(appPid)
  set dialogRows to ""
  tell application "System Events"
    set issuers to every application process whose unix id is not appPid and (visible is true or name contains "Developer Tools" or name is "CoreServicesUIAgent" or name is "Software Update" or name is "SoftwareUpdateNotificationManager" or name is "UserNotificationCenter" or name is "NotificationCenter" or bundle identifier is "com.apple.dt.CommandLineTools.installondemand")
    repeat with issuer in issuers
      try
        set issuerName to name of issuer
        repeat with promptWindow in windows of issuer
          set promptText to my labelOf(contents of promptWindow, "AXWindow")
          repeat with promptItem in entire contents of promptWindow
            set promptElement to contents of promptItem
            try
              set promptRole to value of attribute "AXRole" of promptElement
              if promptRole is in {"AXHeading", "AXStaticText"} then
                set promptText to promptText & " " & my labelOf(promptElement, promptRole)
              end if
            end try
          end repeat
          if promptText contains "command line tools" or promptText contains "command line developer tools" or promptText contains "local network" then
            set dialogRows to dialogRows & "AXSystemDialog" & tab & issuerName & " " & my flat(promptText) & linefeed
          end if
        end repeat
      end try
    end repeat
  end tell
  return dialogRows
end systemDialogs

-- One attribute as text, or "" when it is missing or can't be read.
on attr(el, attrName)
  tell application "System Events"
    try
      set found to value of attribute attrName of el
      if found is missing value then return ""
      if class of found is list then
        set saved to AppleScript's text item delimiters
        set AppleScript's text item delimiters to " "
        set joined to found as text
        set AppleScript's text item delimiters to saved
        return joined
      end if
      return found as text
    on error
      return ""
    end try
  end tell
end attr

-- A subtree, one node per line: depth, role, subrole, DOM classes and, for text, heading and
-- composer, the words. A message's action toolbar and the inside of controls are skipped.
on nodesOf(el, depth)
  set roleName to my attr(el, "AXRole")
  if roleName is "AXToolbar" then return ""
  set nodeWords to ""
  if roleName is "AXStaticText" then set nodeWords to my attr(el, "AXValue")
  if roleName is "AXHeading" then set nodeWords to my attr(el, "AXTitle")
  if roleName is "AXTextArea" then set nodeWords to my attr(el, "AXDescription")
  set row to (depth as text) & tab & roleName & tab & my attr(el, "AXSubrole") & tab & my attr(el, "AXDOMClassList") & tab & my flat(nodeWords) & linefeed
  if depth < 40 and roleName is in {"AXGroup", "AXHeading", "AXList"} then
    tell application "System Events"
      try
        set kids to UI elements of el
      on error
        set kids to {}
      end try
    end tell
    repeat with kid in kids
      set row to row & my nodesOf(contents of kid, depth + 1)
    end repeat
  end if
  return row
end nodesOf

on run argv
  set pid to item 1 of argv as integer
  set mode to item 2 of argv
  set target to item 3 of argv
  set output to ""
  if mode is "read" then set output to my systemDialogs(pid)
  tell application "System Events"
    set matches to application processes whose unix id is pid
    if (count of matches) is 0 then return output
    set appProcess to item 1 of matches
    if (count of windows of appProcess) is 0 then return output
    if mode is "focus" then
      set frontmost of appProcess to true
      return "ok"
    end if
    if mode is "type" or mode is "enter" then
      if my frontPid() is not pid then error "Clawtrate lost focus"
      if mode is "type" then
        keystroke target
      else
        key code 36
      end if
      return "ok"
    end if
    -- The app's main window, its largest: never the pill, a small panel of the same process that
    -- is its front window while a bot uses this Mac.
    set appWindow to missing value
    set biggest to 0
    repeat with candidate in windows of appProcess
      try
        set {candidateWidth, candidateHeight} to size of candidate
        if candidateWidth * candidateHeight > biggest then
          set biggest to candidateWidth * candidateHeight
          set appWindow to contents of candidate
        end if
      end try
    end repeat
    if appWindow is missing value then set appWindow to front window of appProcess
    if mode is "bounds" then
      set {leftEdge, topEdge} to position of appWindow
      set {windowWidth, windowHeight} to size of appWindow
      return (leftEdge as text) & "," & topEdge & "," & windowWidth & "," & windowHeight
    end if
    set itemsInWindow to {appWindow} & (entire contents of appWindow)
    -- Only the open conversation: the region named Conversation, walked child by child, since
    -- reading a web region's whole contents at once fails (-1700) once it holds messages.
    if mode is "conversation" then
      repeat with itemInList in itemsInWindow
        set uiItem to contents of itemInList
        if my attr(uiItem, "AXSubrole") is "AXLandmarkRegion" and my attr(uiItem, "AXDescription") is "Conversation" then
          return my nodesOf(uiItem, 0)
        end if
      end repeat
      return ""
    end if
    repeat with itemInList in itemsInWindow
      set uiItem to contents of itemInList
      try
        set roleName to value of attribute "AXRole" of uiItem
      on error
        set roleName to ""
      end try
      -- A tab (the Work pane's Computer), pressed by its name; never part of a read.
      if mode is "press" and roleName is "AXRadioButton" then
        if my labelOf(uiItem, roleName) is target then
          perform action "AXPress" of uiItem
          return "ok"
        end if
      end if
      if mode is "read" and roleName is "AXWebArea" then
        set output to output & roleName & tab & linefeed
      end if
      if roleName is in {"AXWindow", "AXSheet", "AXDialog", "AXHeading", "AXStaticText", "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox", "AXLink", "AXMenuItem", "AXCheckBox", "AXRadioButton", "AXList", "AXLandmarkNavigation"} then
        set labelText to my labelOf(uiItem, roleName)
        if mode is "read" then
          set output to output & roleName & tab & my flat(labelText) & linefeed
        -- A toggle button (aria-pressed, the Work pane's own) is a check box to Accessibility.
        else if mode is "press" and roleName is in {"AXButton", "AXLink", "AXMenuItem", "AXCheckBox"} then
          if labelText is target or (target is "This computer" and labelText starts with "This computer") then
            perform action "AXPress" of uiItem
            return "ok"
          end if
        else if mode is "compose" and roleName is in {"AXTextField", "AXTextArea"} then
          if labelText starts with "Message" then
            set value of attribute "AXFocused" of uiItem to true
            return "ok"
          end if
        -- What the composer holds; "value:" first, so an empty one is told from none found.
        else if mode is "composer-value" and roleName is in {"AXTextField", "AXTextArea"} then
          if labelText starts with "Message" then
            set held to ""
            try
              set held to value of attribute "AXValue" of uiItem as text
              if held is "missing value" then set held to ""
            end try
            return "value:" & held
          end if
        end if
      end if
    end repeat
  end tell
  return output
end run
