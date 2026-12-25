# Saving guests: conflicting edits and duplicate names (#56, #57)

> Status: approved by the owner, 2026-12-25.

## Rules

1. The form remembers the stored text of the guest it was opened with. Right before saving it reads the guests again:
   if that text changed or the guest is gone, nothing is saved and a message offers "Neu laden" / "Reload".
2. The extension never saves a username another guest has (trimmed, lower case, prefix included; expired and faulty
   records count). It checks before saving and again right after.
3. When the second check finds a namesake, the own save is undone: a new guest is deleted, an edited one gets its
   previous text back. The form stays open with its input and asks for another name. Two people saving the same name
   at once both get undone.
4. When the guests can't be read for the second check, it reads once more. If that fails too, nothing is undone (that could
   overwrite somebody else's change): the form says that the save could not be checked and sends the user to the guest
   list. A write that failed is checked the same way, since ChurchTools may have stored it although its answer got lost.
   "Could not be saved" is only said when ChurchTools refused the write (4xx).
5. When undoing fails, it reads again what is stored and says that. When both guests are still there, or somebody else uses the previous name by now, the form names the duplicate and sends the user to
   the guest list; it can't save again.
6. An own record that somebody else changed or deleted between the save and the second check is never overwritten; the
   form says that the save went through and what happened then.
7. The guest list marks every guest whose name is used more than once and says that none of them can log in.

ChurchTools has no conditional write, so a very short gap between a check and a write remains.

## Structure

`extension/src/guests/saveGuest.ts` holds the save with its checks and has no UI. `GuestFormView.vue` shows its result.
`guestRules.ts` gets `duplicateIds` for the list, `repository.ts` gets `restoreGuest`.
