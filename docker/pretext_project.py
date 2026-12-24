#!/usr/bin/env python3
"""Read what Proofdesk needs from a PreTeXt project, using only the stdlib.

Commands
  pick-target PROJECT_PTX FORMAT [NAME]
      Print "name<TAB>format<TAB>output_dir" for the target to build, where
      output_dir is absolute. With NAME, that target must exist and have
      FORMAT. Without NAME, the first target with FORMAT is chosen, in the
      order project.ptx lists them. Exit 2 when no target fits.
  list-targets PROJECT_PTX
      Print "name<TAB>format" for every target, one per line.
  pinned-version REQUIREMENTS_TXT
      Print the exact PreTeXt version the file pins ("pretext == 2.59.0"),
      or nothing. Only a plain 2.x pin of the pretext package is accepted.

Both manifest versions are understood:
  v2  <project ptx-version="2" output-dir="output">
        <targets><target name="web" format="html" output-dir="web"/></targets>
  v1  <project><targets><target name="web">
        <format>html</format><output-dir>output/web</output-dir>
      </target></targets></project>
"""

import os
import re
import sys
import xml.etree.ElementTree as ET

NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
PIN_PATTERN = re.compile(
    r"^\s*pretext(?:\[[A-Za-z0-9_,\s-]*\])?\s*==\s*(2\.\d{1,3}\.\d{1,3})\s*(?:#.*)?$",
    re.IGNORECASE,
)


def _local(tag):
    """Tag name without any XML namespace."""
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _child_text(element, name):
    for child in element:
        if _local(child.tag) == name and child.text:
            return child.text.strip()
    return None


def read_targets(project_ptx):
    """Return [(name, format, absolute_output_dir)] in manifest order."""
    root = ET.parse(project_ptx).getroot()
    project_dir = os.path.dirname(os.path.abspath(project_ptx))
    v2 = root.get("ptx-version", "").strip() == "2"
    base_output = root.get("output-dir", "output") if v2 else "output"

    targets = []
    for targets_el in root:
        if _local(targets_el.tag) != "targets":
            continue
        for target in targets_el:
            if _local(target.tag) != "target":
                continue
            name = (target.get("name") or "").strip()
            if not NAME_PATTERN.match(name):
                continue
            if v2:
                fmt = (target.get("format") or "").strip().lower()
                out = target.get("output-dir") or name
                out_abs = os.path.join(project_dir, base_output, out)
            else:
                fmt = (_child_text(target, "format") or "").lower()
                out = _child_text(target, "output-dir") or os.path.join("output", name)
                out_abs = os.path.join(project_dir, out)
            targets.append((name, fmt, os.path.normpath(out_abs)))
    return targets


def pick_target(project_ptx, fmt, name=None):
    fmt = fmt.lower()
    for target_name, target_fmt, out in read_targets(project_ptx):
        if target_fmt != fmt:
            continue
        if name and target_name != name:
            continue
        return target_name, target_fmt, out
    return None


def pinned_version(requirements_txt):
    try:
        with open(requirements_txt, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                match = PIN_PATTERN.match(line.rstrip("\n"))
                if match:
                    return match.group(1)
    except OSError:
        return None
    return None


def main(argv):
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 64
    command = argv[1]
    try:
        if command == "pick-target":
            fmt = argv[3] if len(argv) > 3 else "html"
            name = argv[4] if len(argv) > 4 and argv[4] else None
            picked = pick_target(argv[2], fmt, name)
            if not picked:
                return 2
            print("\t".join(picked))
            return 0
        if command == "list-targets":
            for name, fmt, _ in read_targets(argv[2]):
                print(f"{name}\t{fmt}")
            return 0
        if command == "pinned-version":
            version = pinned_version(argv[2])
            if version:
                print(version)
            return 0
    except ET.ParseError as error:
        print(f"project.ptx is not well-formed XML: {error}", file=sys.stderr)
        return 3
    print(f"unknown command: {command}", file=sys.stderr)
    return 64


if __name__ == "__main__":
    sys.exit(main(sys.argv))
