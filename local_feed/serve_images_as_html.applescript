-- serve_images_as_html: Automator Quick Action ("Run AppleScript" action).
-- Workflow receives: files or folders, in Finder.
-- Pick some images/notes (or a folder) in Finder; this writes feed.html + feed-data.js next to them
-- and opens feed.html. With nothing picked, it uses the folder of the front Finder window.
on run {input, parameters}
	set maker to "/Users/stanleytan/Documents/technical/github/vercel_textviewer/local_feed/serve_images_as_html.py"

	set picked to {}
	repeat with anItem in input
		set end of picked to POSIX path of (anItem as alias)
	end repeat
	if (count of picked) is 0 then
		tell application "Finder"
			try
				set end of picked to POSIX path of ((target of front window) as alias)
			on error
				display dialog "No files were selected and no Finder window is open." buttons {"OK"} default button "OK"
				return input
			end try
		end tell
	end if

	set args to ""
	repeat with aPath in picked
		set args to args & " " & quoted form of (aPath as text)
	end repeat

	try
		set pagePath to do shell script "/usr/bin/python3 " & quoted form of maker & args
	on error errorText
		display dialog "serve_images_as_html: " & errorText buttons {"OK"} default button "OK" with icon caution
		return input
	end try

	do shell script "open " & quoted form of pagePath
	return input
end run
