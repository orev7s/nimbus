"""Startup decision for one profile after a manager restart.

Browser containers have no restart policy, so after a reboot the manager sees
them all stopped. A manager-only restart, however, must not wipe a profile that
is still running: ephemeral data is only cleared when the container is down.
"""


def restore_action(p, state):
    if not p["ephemeral"]:
        return ("ensure",)
    if state == "running":
        return ("skip",)
    return ("wipe",)