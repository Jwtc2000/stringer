"""Pull a call type and a location out of a dispatch transcript.

This is deliberately simple keyword and pattern matching. Speech-to-text on
scanner audio is noisy, and dispatch talk is terse, so anything this finds
is a hint for a human to check, never a fact. STRINGER labels every scanner
item as unverified for that reason.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

# Ordered most to least newsworthy: the first match wins.
# (pattern, label, category)
CALL_TYPES: list[tuple[str, str, str]] = [
    (r"\bshots? fired\b|\bshooting\b|\bgunshot|\bshot (?:at|someone|him|her)\b|\bgsw\b", "Shots fired / shooting", "police"),
    (r"\bstabb(?:ing|ed)\b", "Stabbing", "police"),
    (r"\bofficer (?:down|needs help)\b|\bhelp the officer\b", "Officer needs help", "police"),
    (r"\b(?:vehicle |foot )?pursuit\b|\bin pursuit\b", "Pursuit", "police"),
    (r"\b(?:armed )?robbery\b|\brobbed\b|\bcarjack", "Robbery", "police"),
    (r"\bstructure fire\b|\bhouse fire\b|\bfire\b|\bsmoke\b|\bflames\b", "Fire", "fire"),
    (r"\b(?:person|man|woman|suspect|subject) with a (?:gun|knife|weapon)\b|\bweapon\b|\bgun\b|\bknife\b|\bfirearm\b", "Weapon", "police"),
    (r"\b(?:fatal|fatality|deceased|doa)\b", "Death investigation", "police"),
    (r"\bhit and run\b|\bcollision\b|\bcrash\b|\bmvc\b|\bmva\b|\baccident\b|\brollover\b|\bpedestrian struck\b|\bped struck\b", "Collision", "police"),
    (r"\bassault(?:ed)?\b|\bfight\b|\bfighting\b|\bbeat(?:ing)? (?:up|him|her)\b", "Assault / fight", "police"),
    (r"\bdomestic\b|\bdv\b", "Domestic violence", "police"),
    (r"\bburglary\b|\bbreak[- ]?in\b|\bbreaking in\b|\bprowler\b", "Burglary", "police"),
    (r"\boverdose\b|\bunconscious\b|\bnot breathing\b|\bcardiac\b|\bmedics?\b|\baid response\b", "Medical", "medical"),
    (r"\bstolen (?:car|vehicle|auto)\b|\bauto theft\b|\bstolen\b", "Stolen vehicle", "police"),
    (r"\bshoplift|\btheft\b", "Theft", "police"),
    (r"\bdisturbance\b|\bnoise\b|\bargument\b", "Disturbance", "police"),
    (r"\bwelfare check\b|\bcheck (?:on )?the welfare\b", "Welfare check", "police"),
    (r"\bsuspicious\b", "Suspicious circumstances", "police"),
    (r"\btrespass", "Trespass", "police"),
    (r"\balarm\b", "Alarm", "police"),
    (r"\bmissing (?:person|child|juvenile)\b|\brunaway\b", "Missing person", "police"),
]
_CALL_TYPES = [(re.compile(p, re.I), label, cat) for p, label, cat in CALL_TYPES]

# Big-ticket call types that STRINGER treats as worth a closer look. They
# are still shown as unverified; this only drives sorting/labels on our side.
SERIOUS = {"Shots fired / shooting", "Stabbing", "Officer needs help", "Pursuit", "Fire", "Death investigation"}

_DIR = r"(?:Northeast|Northwest|Southeast|Southwest|North|South|East|West|NE|NW|SE|SW|N|S|E|W)\.?(?![A-Za-z])"
_ORD = r"\d{1,3}(?:st|nd|rd|th)"
_SUFFIX = (
    r"(?:Avenue|Ave|Street|St|Way|Boulevard|Blvd|Place|Pl|Drive|Dr|Road|Rd|Court|Ct|"
    r"Lane|Ln|Parkway|Pkwy|Terrace|Ter)\.?"
)

# Seattle street names that commonly show up on air without a suffix
# ("3rd and Pine"). Used to tell an intersection from "copy and clear".
SEATTLE_STREETS = [
    "Admiral", "Airport", "Alaska", "Alaskan", "Aloha", "Ambaum", "Andover", "Aurora", "Avalon",
    "Barton", "Battery", "Beacon", "Bell", "Bellevue", "Belmont", "Blanchard", "Boren", "Boylston",
    "Broadway", "California", "Cedar", "Cherry", "Cloverdale", "Columbia", "Dearborn", "Delridge",
    "Denny", "Dexter", "Eastlake", "Elliott", "Fairview", "Fauntleroy", "Fremont", "Galer", "Genesee",
    "Graham", "Greenwood", "Harrison", "Harvard", "Henderson", "Holden", "Holman", "Howell", "Hudson",
    "Jackson", "James", "John", "Juneau", "Lander", "Leary", "Lenora", "Madison", "Main", "Marion",
    "Market", "Massachusetts", "Melrose", "Mercer", "Michigan", "MLK", "Montlake", "Morgan",
    "Myrtle", "Northgate", "Olive", "Orcas", "Othello", "Pacific", "Phinney", "Pike", "Pine",
    "Rainier", "Republican", "Roosevelt", "Roxbury", "Roy", "Seneca", "Spokane", "Spring", "Stewart",
    "Stone", "Summit", "Sylvan", "Terry", "Thomas", "Union", "University", "Valley", "Vine",
    "Virginia", "Wall", "Washington", "Western", "Westlake", "Yale", "Yesler",
]
_KNOWN = r"(?:" + "|".join(SEATTLE_STREETS) + r"|Martin Luther King(?: Jr)?|Lake City|Sand Point|Stone Way|Lake Washington)"

# A street: optional leading direction, a name (ordinal, known street, or a
# capitalised word followed by a suffix), optional suffix, optional trailing direction.
_NAME_STRICT = rf"(?:{_ORD}|{_KNOWN})"
_STREET = (
    rf"(?:{_DIR}\s+)?(?:{_NAME_STRICT}(?:\s+{_SUFFIX})?|[A-Z][a-z]+(?:\s[A-Z][a-z]+)?\s+{_SUFFIX})"
    rf"(?:\s+{_DIR})?"
)

_BLOCK = re.compile(rf"\b(\d{{1,3}}(?:00)?)\s+block\s+(?:of\s+)?({_STREET})", re.I)
_ADDRESS = re.compile(rf"\b(\d{{2,5}})\s+({_STREET})")
_INTERSECTION = re.compile(rf"({_STREET})\s+(?:and|&|at|/)\s+({_STREET})")


@dataclass
class Extracted:
    call_type: Optional[str]
    category: str
    location: Optional[str]
    location_kind: Optional[str]  # block | address | intersection
    serious: bool


def _clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip(" ,.")


def find_call_type(text: str) -> tuple[Optional[str], str]:
    for rx, label, cat in _CALL_TYPES:
        if rx.search(text):
            return label, cat
    return None, "police"


def find_location(text: str) -> tuple[Optional[str], Optional[str]]:
    m = _BLOCK.search(text)
    if m:
        num = m.group(1)
        if len(num) <= 2:  # "15 block" is said for "1500 block"
            num = num + "00"
        return f"{num} block of {_clean(m.group(2))}", "block"
    m = _INTERSECTION.search(text)
    if m:
        return f"{_clean(m.group(1))} & {_clean(m.group(2))}", "intersection"
    m = _ADDRESS.search(text)
    if m:
        return f"{m.group(1)} {_clean(m.group(2))}", "address"
    return None, None


def extract(text: str) -> Extracted:
    call_type, category = find_call_type(text or "")
    location, kind = find_location(text or "")
    return Extracted(call_type, category, location, kind, call_type in SERIOUS)
