-- Read the app’s accessible window and any system alerts beside it.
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

on run argv
  set pid to item 1 of argv as integer
  set mode to item 2 of argv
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
    repeat with itemInList in itemsInWindow
      set uiItem to contents of itemInList
      try
        set roleName to value of attribute "AXRole" of uiItem
      on error
        set roleName to ""
      end try
      if roleName is "AXWebArea" then
        set output to output & roleName & tab & linefeed
      end if
      if roleName is in {"AXWindow", "AXSheet", "AXDialog", "AXHeading", "AXStaticText", "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox", "AXLink", "AXMenuItem", "AXCheckBox", "AXRadioButton", "AXList", "AXLandmarkNavigation"} then
        set labelText to my labelOf(uiItem, roleName)
        set output to output & roleName & tab & my flat(labelText) & linefeed
      end if
    end repeat
  end tell
  return output
end run
