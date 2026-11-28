-- System Events reads and presses both Chromium's accessible controls and macOS sheets.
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

-- TEMPORARY diagnostic: the window's Accessibility tree, one node per line. Raw: the driver
-- keeps this on the runner and publishes only a sanitized shape of it.
property treeBudget : 4000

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

on treeOf(el, depth)
  if treeBudget is less than or equal to 0 then return ""
  set treeBudget to treeBudget - 1
  set roleName to my attr(el, "AXRole")
  set row to (depth as text) & tab & roleName & tab & my attr(el, "AXSubrole") & tab & my attr(el, "AXDOMIdentifier") & tab & my attr(el, "AXDOMClassList") & tab & my flat(my attr(el, "AXDescription")) & tab & my flat(my attr(el, "AXTitle")) & tab & my flat(my attr(el, "AXValue")) & linefeed
  if depth < 60 then
    tell application "System Events"
      try
        set kids to UI elements of el
      on error
        set kids to {}
      end try
    end tell
    repeat with kid in kids
      set row to row & my treeOf(contents of kid, depth + 1)
    end repeat
  end if
  return row
end treeOf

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
      if frontmost of appProcess is false then error "Clawtrate lost focus"
      if mode is "type" then
        keystroke target
      else
        key code 36
      end if
      return "ok"
    end if
    set appWindow to front window of appProcess
    if mode is "tree" then return my treeOf(appWindow, 0)
    if mode is "bounds" then
      set {leftEdge, topEdge} to position of appWindow
      set {windowWidth, windowHeight} to size of appWindow
      return (leftEdge as text) & "," & topEdge & "," & windowWidth & "," & windowHeight
    end if
    set itemsInWindow to {appWindow} & (entire contents of appWindow)
    -- Only the open conversation's messages: the text inside the region named Transcript.
    if mode is "transcript" then
      repeat with itemInList in itemsInWindow
        set uiItem to contents of itemInList
        set regionName to ""
        try
          set regionName to value of attribute "AXDescription" of uiItem as text
        end try
        if regionName is not "Transcript" then
          try
            set regionName to value of attribute "AXTitle" of uiItem as text
          end try
        end if
        if regionName is "Transcript" then
          repeat with innerItem in entire contents of uiItem
            set innerElement to contents of innerItem
            try
              set innerRole to value of attribute "AXRole" of innerElement
              if innerRole is in {"AXStaticText", "AXHeading"} then
                set output to output & innerRole & tab & my flat(my labelOf(innerElement, innerRole)) & linefeed
              end if
            end try
          end repeat
          return output & "AXTranscript" & tab & "found"
        end if
      end repeat
      return "AXTranscript" & tab & "missing"
    end if
    repeat with itemInList in itemsInWindow
      set uiItem to contents of itemInList
      try
        set roleName to value of attribute "AXRole" of uiItem
      on error
        set roleName to ""
      end try
      if mode is "read" and roleName is "AXWebArea" then
        set output to output & roleName & tab & linefeed
      end if
      if roleName is in {"AXWindow", "AXSheet", "AXDialog", "AXHeading", "AXStaticText", "AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox", "AXLink", "AXMenuItem", "AXCheckBox", "AXList", "AXLandmarkNavigation"} then
        set labelText to my labelOf(uiItem, roleName)
        if mode is "read" then
          set output to output & roleName & tab & my flat(labelText) & linefeed
        else if mode is "press" and roleName is in {"AXButton", "AXLink", "AXMenuItem"} then
          if labelText is target or (target is "This computer" and labelText starts with "This computer") then
            perform action "AXPress" of uiItem
            return "ok"
          end if
        else if mode is "compose" and roleName is in {"AXTextField", "AXTextArea"} then
          if labelText starts with "Message" then
            set value of attribute "AXFocused" of uiItem to true
            return "ok"
          end if
        end if
      end if
    end repeat
  end tell
  return output
end run
