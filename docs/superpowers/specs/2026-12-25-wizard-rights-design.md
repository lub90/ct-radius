# Setup wizard and access page: who gets which right (#52)

> Status: approved by the owner, 2026-12-25.

## Rights table

Admins keep reading `access` but no longer edit it: only the operator changes the groups and the API user, as the pages
already have it. Existing installations: the rights check lists the old right as an additional one with "Recht
entziehen". Nothing is revoked automatically. Reading or writing the data of any category outside the table is listed. For the two table groups an additional right is reported even when only
operators are members right now.

## Wizard re-run

Steps 3 to 5 are always shown and confirmed once per run, prefilled with the stored groups and person. Confirming an
unchanged value writes nothing. A group picked in step 3 counts from then on, also over the stored one. When another
group is picked once settings are stored (readable or not), the step does what "Gruppe ändern" on the access page does (#108): the same
question naming the groups, then `changeGroup` (grant, save, revoke), with the same way to continue after a failure. The
state shown is the state changed; if the stored groups differ meanwhile, nothing is granted or revoked. On a
first setup (no settings yet), or when the other role's group is gone, there is nothing to move with: a previous group keeps
rights it already has, and a warning says so. When one group is stored for both roles, step 4 only stores the new
managers group: the old one stays the admin group, whose rights include the managers' ones. Each step starts from groups read after the step before, and
nothing is written over stored groups that differ from the shown ones. A group that may hold rights after a stopped
change and isn't used in the end is named in step 7. Another API user: the previous one keeps the read rights on purpose, since
the server may still use its token; a warning says to switch the server and then revoke them on the access page.

## Confirming a grant

Before step 7 and before "Reparieren" one dialog per recipient names it: name, ID, number of members (groups), role and
every right it gets (`view group` with the name and ID of the managers group). Only after all of them are confirmed is anything granted.

- The rights come from the rights table or, for a repair, from the changes that will be sent.
- If a name can't be read, nothing is granted. A member count ChurchTools refuses to show (403: a group the operator
  isn't in, e.g. a new, empty one) is shown as "not readable" and doesn't block, or a first setup could never finish.
- `access` must still hold the confirmed groups, API user and revision right before the grant, else nothing is granted and the page asks again.

## Structure

`setup/grants.ts` loads the recipients, `setup/useGrantConfirm.ts` asks, `finishSetup` takes the confirmed
`access` value and grants to exactly that.
