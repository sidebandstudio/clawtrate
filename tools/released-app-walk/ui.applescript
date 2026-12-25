-- One look at a program's windows, or one press in them.
-- argv: "pid:<n>" or "name:<process>", mode, target, which (1 = the first).
property controls : {"AXButton", "AXLink", "AXMenuItem", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle"}
property fields : {"AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField"}
property wordsOnly : {"AXHeading", "AXStaticText", "AXWindow", "AXSheet", "AXDialog", "AXImage", "AXProgressIndicator"}

on flat(valueText)
  set saved to AppleScript's text item delimiters
  set AppleScript's text item delimiters to " "
  set parts to paragraphs of valueText
  set clean to parts as text
  set AppleScript's text item delimiters to saved
  return clean
end flat

on labelOf(el, roleName)
  tell application "System Events"
    if roleName is in {"AXStaticText", "AXHeading"} then
      try
        set said to value of el as text
        if said is not "" and said is not "missing value" then return my flat(said)
      end try
    end if
    repeat with field in {"AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp"}
      try
        set said to value of attribute (contents of field) of el as text
        if said is not "" and said is not "missing value" then return my flat(said)
      end try
    end repeat
  end tell
  return ""
end labelOf

on roleOf(el)
  tell application "System Events"
    try
      return value of attribute "AXRole" of el
    on error
      return ""
    end try
  end tell
end roleOf

-- Every element under el, in the order they stand. Used where a whole read of a window fails.
on everyPart(el, depth)
  set found to {el}
  if depth > 45 then return found
  tell application "System Events"
    try
      set kids to UI elements of el
    on error
      set kids to {}
    end try
  end tell
  repeat with kid in kids
    set found to found & my everyPart(contents of kid, depth + 1)
  end repeat
  return found
end everyPart

on run argv
  set who to item 1 of argv
  set mode to item 2 of argv
  set target to ""
  set which to 1
  if (count of argv) > 2 then set target to item 3 of argv
  if (count of argv) > 3 then set which to item 4 of argv as integer
  tell application "System Events"
    if who starts with "pid:" then
      set matches to application processes whose unix id is ((text 5 thru -1 of who) as integer)
    else
      set matches to application processes whose name is (text 6 thru -1 of who)
    end if
    if (count of matches) is 0 then return "no process"
    set proc to item 1 of matches
    if mode is "focus" then
      set frontmost of proc to true
      return "ok"
    end if
    if mode is "type" then
      keystroke target
      return "ok"
    end if
    if mode is "key" then
      key code (target as integer)
      return "ok"
    end if
    if (count of windows of proc) is 0 then return "no window"
    set output to ""
    set seen to 0
    repeat with oneWindow in windows of proc
      set here to contents of oneWindow
      try
        set all to {here} & (entire contents of here)
      on error
        set all to my everyPart(here, 0)
      end try
      repeat with one in all
        set el to contents of one
        set roleName to my roleOf(el)
        if roleName is in controls or roleName is in fields or roleName is in wordsOnly then
          set said to my labelOf(el, roleName)
          if mode is "read" then
            set state to ""
            if roleName is in controls then
              try
                if (value of attribute "AXEnabled" of el) is false then set state to "off"
              end try
            end if
            if said is not "" then set output to output & roleName & tab & state & tab & said & linefeed
          else if mode is "press" and roleName is in controls and (said is target or (target ends with "*" and said starts with (text 1 thru -2 of target))) then
            set seen to seen + 1
            if seen is which then
              perform action "AXPress" of el
              return "ok"
            end if
          else if mode is "field" and roleName is in fields and (target is "" or said starts with target) then
            set value of attribute "AXFocused" of el to true
            return "ok"
          end if
        end if
      end repeat
    end repeat
  end tell
  if mode is "read" then return output
  return "not found"
end run
