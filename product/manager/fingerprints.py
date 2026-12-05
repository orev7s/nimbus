"""Per-profile fingerprint generator.

Each profile gets its own timezone, accept-language, screen size,
hardwareConcurrency and a platform-consistent Linux Firefox user agent, so two
profiles never look like the same machine. Pairs are reused from the existing
lab (docker-compose.yml) and extended with more real-world combinations.
"""
import random

# (timezone, accept-language) pairs seen in the lab plus common locales.
LOCALES = [
    ("America/New_York", "en-US,en;q=0.9"),
    ("Europe/Berlin", "de-DE,de;q=0.9,en-US;q=0.7,en;q=0.6"),
    ("Asia/Tokyo", "ja-JP,ja;q=0.9,en-US;q=0.7,en;q=0.6"),
    ("Australia/Sydney", "en-AU,en;q=0.9"),
    ("America/Sao_Paulo", "pt-BR,pt;q=0.9,en-US;q=0.7,en;q=0.6"),
    ("Europe/London", "en-GB,en;q=0.9"),
    ("Europe/Paris", "fr-FR,fr;q=0.9,en-US;q=0.7,en;q=0.6"),
    ("Europe/Madrid", "es-ES,es;q=0.9,en;q=0.7"),
    ("Europe/Amsterdam", "nl-NL,nl;q=0.9,en;q=0.7"),
    ("Europe/Warsaw", "pl-PL,pl;q=0.9,en;q=0.6"),
    ("America/Chicago", "en-US,en;q=0.9"),
    ("America/Los_Angeles", "en-US,en;q=0.9"),
    ("America/Mexico_City", "es-MX,es;q=0.9,en;q=0.7"),
    ("Asia/Singapore", "en-SG,en;q=0.9"),
    ("Asia/Kolkata", "en-IN,en;q=0.9,hi;q=0.7"),
    ("Asia/Seoul", "ko-KR,ko;q=0.9,en;q=0.7"),
    ("Europe/Rome", "it-IT,it;q=0.9,en;q=0.7"),
    ("Europe/Stockholm", "sv-SE,sv;q=0.9,en;q=0.7"),
    ("Africa/Johannesburg", "en-ZA,en;q=0.9"),
    ("America/Toronto", "en-CA,en;q=0.9"),
]

# Capped at 1600x900: every pixel is encoded and shipped over VNC, and a
# 2560x1440 remote screen costs ~4x the CPU of 1280x720 on a 1-vCPU host.
SCREENS = [
    "1600x900x24", "1366x768x24", "1536x864x24", "1280x720x24",
    "1440x900x24", "1360x768x24",
]

HWC = ["2", "4", "8", "12", "16", "6", "10"]

# Linux Firefox 128 user agents; only the distro token varies so the UA stays
# internally consistent (all x86_64, same Gecko/Firefox version).
UA_PLATFORMS = ["Linux x86_64", "Ubuntu", "Fedora", "Debian", "Arch Linux"]
FF_VERSION = "128.0"


def new_fingerprint():
    tz, lang = random.choice(LOCALES)
    platform = random.choice(UA_PLATFORMS)
    ua = f"Mozilla/5.0 (X11; {platform}; rv:{FF_VERSION}) Gecko/20100101 Firefox/{FF_VERSION}"
    return {
        "tz": tz,
        "lang": lang,
        "screen": random.choice(SCREENS),
        "hwc": random.choice(HWC),
        "ua": ua,
    }
