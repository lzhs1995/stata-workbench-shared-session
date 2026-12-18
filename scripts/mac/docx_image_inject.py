#!/usr/bin/env python3
"""Inject Workbench image markers into a saved DOCX without using PyStata images."""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import struct
import sys
import tempfile
import zipfile
from pathlib import Path
from xml.dom import Node, minidom
from xml.etree import ElementTree as ET


NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "pr": "http://schemas.openxmlformats.org/package/2006/relationships",
    "ct": "http://schemas.openxmlformats.org/package/2006/content-types",
}

for prefix in ("w", "r", "wp", "a", "pic"):
    ET.register_namespace(prefix, NS[prefix])
ET.register_namespace("", NS["pr"])

MARKER_RE = re.compile(
    r"^__CODEX_DOCX_IMAGE_V1__\|(?:cwd=(?P<cwd>.*?)\|)?(?:stage=(?P<stage>[^|]*)\|)?"
    r"path=(?P<path>.*?)\|width=(?P<width>.*?)\|height=(?P<height>.*?)"
    r"\|__END_CODEX_DOCX_IMAGE_V1__$"
)
REL_IMAGE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
PIC_URI = "http://schemas.openxmlformats.org/drawingml/2006/picture"
EMU_PER_INCH = 914400


def q(prefix: str, name: str) -> str:
    return f"{{{NS[prefix]}}}{name}"


def parse_length(value: str) -> float | None:
    value = value.strip().lower()
    if not value:
        return None
    match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*(in|cm|mm|pt|px)?", value)
    if not match:
        raise ValueError(f"unsupported image dimension: {value}")
    number = float(match.group(1))
    unit = match.group(2) or "in"
    if number <= 0:
        raise ValueError(f"image dimension must be positive: {value}")
    return {
        "in": number,
        "cm": number / 2.54,
        "mm": number / 25.4,
        "pt": number / 72.0,
        "px": number / 96.0,
    }[unit]


def image_size(path: Path) -> tuple[int, int, str, str]:
    data = path.read_bytes()
    suffix = path.suffix.lower()
    if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 24:
        width, height = struct.unpack(">II", data[16:24])
        return width, height, "png", "image/png"
    if data.startswith(b"\xff\xd8"):
        pos = 2
        while pos + 4 <= len(data):
            if data[pos] != 0xFF:
                pos += 1
                continue
            marker = data[pos + 1]
            pos += 2
            if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                continue
            if pos + 2 > len(data):
                break
            length = struct.unpack(">H", data[pos : pos + 2])[0]
            if length < 2 or pos + length > len(data):
                break
            if marker in {
                0xC0,
                0xC1,
                0xC2,
                0xC3,
                0xC5,
                0xC6,
                0xC7,
                0xC9,
                0xCA,
                0xCB,
                0xCD,
                0xCE,
                0xCF,
            }:
                height, width = struct.unpack(">HH", data[pos + 3 : pos + 7])
                return width, height, "jpg", "image/jpeg"
            pos += length
    raise ValueError(f"unsupported or invalid DOCX image: {path} ({suffix or 'no extension'})")


def image_extent(path: Path, width_text: str, height_text: str) -> tuple[int, int, str, str]:
    pixel_width, pixel_height, extension, content_type = image_size(path)
    width_in = parse_length(width_text)
    height_in = parse_length(height_text)
    if width_in is None and height_in is None:
        width_in = pixel_width / 96.0
        height_in = pixel_height / 96.0
    elif width_in is None:
        width_in = height_in * pixel_width / pixel_height
    elif height_in is None:
        height_in = width_in * pixel_height / pixel_width
    return (
        max(1, round(width_in * EMU_PER_INCH)),
        max(1, round(height_in * EMU_PER_INCH)),
        extension,
        content_type,
    )


def drawing_run(rel_id: str, name: str, doc_pr_id: int, cx: int, cy: int) -> ET.Element:
    run = ET.Element(q("w", "r"))
    drawing = ET.SubElement(run, q("w", "drawing"))
    inline = ET.SubElement(
        drawing,
        q("wp", "inline"),
        {"distT": "0", "distB": "0", "distL": "0", "distR": "0"},
    )
    ET.SubElement(inline, q("wp", "extent"), {"cx": str(cx), "cy": str(cy)})
    ET.SubElement(inline, q("wp", "effectExtent"), {"l": "0", "t": "0", "r": "0", "b": "0"})
    ET.SubElement(inline, q("wp", "docPr"), {"id": str(doc_pr_id), "name": name})
    frame = ET.SubElement(inline, q("wp", "cNvGraphicFramePr"))
    ET.SubElement(frame, q("a", "graphicFrameLocks"), {"noChangeAspect": "1"})
    graphic = ET.SubElement(inline, q("a", "graphic"))
    graphic_data = ET.SubElement(graphic, q("a", "graphicData"), {"uri": PIC_URI})
    picture = ET.SubElement(graphic_data, q("pic", "pic"))
    nv = ET.SubElement(picture, q("pic", "nvPicPr"))
    ET.SubElement(nv, q("pic", "cNvPr"), {"id": "0", "name": name})
    ET.SubElement(nv, q("pic", "cNvPicPr"))
    fill = ET.SubElement(picture, q("pic", "blipFill"))
    ET.SubElement(fill, q("a", "blip"), {q("r", "embed"): rel_id})
    stretch = ET.SubElement(fill, q("a", "stretch"))
    ET.SubElement(stretch, q("a", "fillRect"))
    shape = ET.SubElement(picture, q("pic", "spPr"))
    transform = ET.SubElement(shape, q("a", "xfrm"))
    ET.SubElement(transform, q("a", "off"), {"x": "0", "y": "0"})
    ET.SubElement(transform, q("a", "ext"), {"cx": str(cx), "cy": str(cy)})
    geometry = ET.SubElement(shape, q("a", "prstGeom"), {"prst": "rect"})
    ET.SubElement(geometry, q("a", "avLst"))
    return run


def next_numeric_id(values: list[str], prefix: str = "") -> int:
    numbers = []
    for value in values:
        text = value[len(prefix) :] if prefix and value.startswith(prefix) else value
        if text.isdigit():
            numbers.append(int(text))
    return max(numbers, default=0) + 1


def ensure_content_type(root: ET.Element, extension: str, content_type: str) -> None:
    for child in root.findall(q("ct", "Default")):
        if child.get("Extension", "").lower() == extension.lower():
            return
    ET.SubElement(root, q("ct", "Default"), {"Extension": extension, "ContentType": content_type})


def stage_dir(token: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{24}", token):
        raise ValueError("DOCX_IMAGE_COMPAT_INVALID_STAGE")
    return Path(tempfile.gettempdir()).resolve() / f"wb-docx-stage-{token}"


def stage_image(src: Path, receipt: Path, sips: str | None) -> None:
    # Stata runs this shell command at image time, once per loop iteration.
    # Only the pointer is a Stata tempfile. The snapshot survives a selection.
    src = src.expanduser()
    is_svg = src.suffix.lower() == ".svg"
    src = src.resolve(strict=True)
    if not src.is_file():
        raise ValueError(f"DOCX_IMAGE_COMPAT_IMAGE_MISSING: {src}")
    token = secrets.token_hex(12)
    root = stage_dir(token)
    root.mkdir(mode=0o700)  # a collision is never ours to clean up
    image = root / "image.png"
    try:
        if is_svg:
            if not sips:
                raise ValueError("DOCX_IMAGE_COMPAT_SVG_HELPER_MISSING")
            subprocess.run(["/bin/sh", sips, "--svg", str(src), "--out", str(image),
                            "--format", "png", "--width", "1200"], check=True, timeout=100)
            (root / "image.png.__pngcompat_ok").unlink()
        else:
            with src.open("rb") as source, image.open("xb") as target:
                shutil.copyfileobj(source, target)
        image_size(image)  # the bytes determine the actual PNG/JPEG media type
        with (root / ".owner").open("x", encoding="ascii") as owner:
            owner.write(f"{token}:{image.stat().st_ino}")
        with receipt.open("x", encoding="ascii") as pointer:
            pointer.write(token)
    except Exception:
        shutil.rmtree(root)
        raise


def owned_image(token: str) -> Path:
    root = stage_dir(token)
    image, owner = root / "image.png", root / ".owner"
    info = root.lstat()
    if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700
            or info.st_uid != os.getuid() or not stat.S_ISREG(owner.lstat().st_mode)
            or not stat.S_ISREG(image.lstat().st_mode)
            or owner.read_text(encoding="ascii") != f"{token}:{image.stat().st_ino}"):
        raise ValueError("DOCX_IMAGE_COMPAT_UNOWNED_STAGE")
    return image


def discard_stage(token: str) -> None:
    image = owned_image(token)
    image.unlink()
    (image.parent / ".owner").unlink()
    image.parent.rmdir()


def marker_image(marker: re.Match[str], stages: set[str]) -> Path:
    token = marker["stage"]
    if token is not None and not re.fullmatch(r"`__wb_ds_[0-9a-f]{8}'", token):
        image = owned_image(token)
        stages.add(token)
        return image
    # Legacy markers and unexpanded source fixtures have no owned snapshot.
    # Their path is read-only, even if it resembles a former staging filename.
    cwd = Path(marker["cwd"] or ".")
    return (cwd if cwd.is_absolute() else Path.cwd()) / Path(marker["path"]).expanduser()


def inject(docx_path: Path) -> dict[str, object]:
    if not docx_path.exists() or not zipfile.is_zipfile(docx_path):
        raise ValueError(f"DOCX_IMAGE_COMPAT_INVALID_DOCX: {docx_path}")

    with zipfile.ZipFile(docx_path, "r") as source:
        names = source.namelist()
        required = {"word/document.xml", "word/_rels/document.xml.rels", "[Content_Types].xml"}
        missing = sorted(required.difference(names))
        if missing:
            raise ValueError(f"DOCX_IMAGE_COMPAT_MISSING_PARTS: {','.join(missing)}")
        # Prefixes inside mc:Ignorable, mc:Choice/@Requires and other QName
        # values depend on the original namespace scope. ElementTree drops
        # declarations used only by those values and can rename/rebind prefixes.
        # DOM retains the original declarations at their original elements.
        document = minidom.parseString(source.read("word/document.xml"))
        relationships = ET.fromstring(source.read("word/_rels/document.xml.rels"))
        content_types = ET.fromstring(source.read("[Content_Types].xml"))
        markers: list[tuple[minidom.Element, re.Match[str]]] = []
        unresolved = []
        for text_node in document.getElementsByTagNameNS(NS["w"], "t"):
            text = "".join(child.data for child in text_node.childNodes
                           if child.nodeType in (Node.TEXT_NODE, Node.CDATA_SECTION_NODE))
            marker = MARKER_RE.fullmatch(text)
            if marker:
                markers.append((text_node, marker))
            elif "__CODEX_DOCX_IMAGE_V1__" in text:
                unresolved.append(text)
        if unresolved:
            raise ValueError("DOCX_IMAGE_COMPAT_MALFORMED_MARKER")
        if not markers:
            return {"ok": True, "docx": str(docx_path), "injected": 0, "unchanged": True}

        rel_ids = [node.get("Id", "") for node in relationships]
        next_rel = next_numeric_id(rel_ids, "rId")
        doc_pr_ids = [node.getAttribute("id")
                      for node in document.getElementsByTagNameNS(NS["wp"], "docPr")]
        next_doc_pr = next_numeric_id(doc_pr_ids)
        media_names = {name.rsplit("/", 1)[-1] for name in names if name.startswith("word/media/")}
        additions: dict[str, bytes] = {}

        stages: set[str] = set()
        for index, (text_node, marker) in enumerate(markers, start=1):
            image_path = marker_image(marker, stages)
            if not image_path.exists():
                raise ValueError(f"DOCX_IMAGE_COMPAT_IMAGE_MISSING: {image_path}")
            cx, cy, extension, content_type = image_extent(image_path, marker["width"], marker["height"])
            media_index = index
            media_name = f"imageCodex{media_index}.{extension}"
            while media_name in media_names:
                media_index += 1
                media_name = f"imageCodex{media_index}.{extension}"
            media_names.add(media_name)
            additions[f"word/media/{media_name}"] = image_path.read_bytes()
            rel_id = f"rId{next_rel}"
            next_rel += 1
            ET.SubElement(
                relationships,
                q("pr", "Relationship"),
                {"Id": rel_id, "Type": REL_IMAGE, "Target": f"media/{media_name}"},
            )
            ensure_content_type(content_types, extension, content_type)

            run = text_node.parentNode
            while run is not None and not (
                run.nodeType == Node.ELEMENT_NODE
                and run.namespaceURI == NS["w"] and run.localName == "r"
            ):
                run = run.parentNode
            if run is None:
                raise ValueError("DOCX_IMAGE_COMPAT_MARKER_WITHOUT_RUN")
            parent = run.parentNode
            if parent is None:
                raise ValueError("DOCX_IMAGE_COMPAT_RUN_WITHOUT_PARENT")
            # The new run carries its own complete namespace declarations,
            # so even a document that rebinds w/r/a/wp/pic stays well-formed.
            drawing = minidom.parseString(ET.tostring(
                drawing_run(rel_id, media_name, next_doc_pr, cx, cy), encoding="utf-8"
            ))
            parent.replaceChild(document.importNode(drawing.documentElement, deep=True), run)
            drawing.unlink()
            next_doc_pr += 1

        # LibreOffice can reject a package when Content_Types uses an ns0 prefix.
        # ElementTree's default namespace is process-global; restore the package
        # relationships namespace even on failure, including for later injections.
        ET.register_namespace("", NS["ct"])
        try:
            content_types_xml = ET.tostring(content_types, encoding="utf-8", xml_declaration=True)
        finally:
            ET.register_namespace("", NS["pr"])

        rewritten = {
            "word/document.xml": document.toxml(encoding="utf-8"),
            "word/_rels/document.xml.rels": ET.tostring(
                relationships, encoding="utf-8", xml_declaration=True
            ),
            "[Content_Types].xml": content_types_xml,
        }
        temp_fd, temp_name = tempfile.mkstemp(prefix=f".{docx_path.name}.", suffix=".tmp", dir=docx_path.parent)
        os.close(temp_fd)
        try:
            with zipfile.ZipFile(temp_name, "w") as target:
                for info in source.infolist():
                    if info.filename in rewritten:
                        target.writestr(info, rewritten[info.filename])
                    else:
                        target.writestr(info, source.read(info.filename))
                for name, data in additions.items():
                    target.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)
            with zipfile.ZipFile(temp_name, "r") as verify:
                bad = verify.testzip()
                if bad:
                    raise ValueError(f"DOCX_IMAGE_COMPAT_ZIP_VERIFY_FAILED: {bad}")
                xml = verify.read("word/document.xml")
                if b"__CODEX_DOCX_IMAGE_V1__" in xml:
                    raise ValueError("DOCX_IMAGE_COMPAT_MARKER_REMAINED")
            shutil.copymode(docx_path, temp_name)
            # Windows refuses replacement while the original ZIP handle is open.
            source.close()
            os.replace(temp_name, docx_path)
            for token in stages:
                discard_stage(token)
        finally:
            if os.path.exists(temp_name):
                os.unlink(temp_name)

    return {
        "ok": True,
        "docx": str(docx_path),
        "injected": len(markers),
        "unchanged": False,
        "media": sorted(additions),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--docx")
    mode.add_argument("--stage", action="store_true")
    mode.add_argument("--discard")
    parser.add_argument("--src", type=Path)
    parser.add_argument("--receipt", type=Path)
    parser.add_argument("--sips")
    args = parser.parse_args()
    if args.stage or args.discard is not None:
        try:
            if args.stage:
                if not args.src or not args.receipt:
                    parser.error("--stage requires --src and --receipt")
                stage_image(args.src, args.receipt, args.sips)
            else:
                discard_stage(args.discard)
            return 0
        except Exception as error:
            print(f"DOCX_IMAGE_COMPAT_STAGE_FAILED: {error}", file=sys.stderr)
            return 69
    docx_path = Path(args.docx).expanduser()
    marker_path = Path(str(docx_path) + ".__docxcompat_ok")
    try:
        result = inject(docx_path)
        marker_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        # codex patch rc.7.10.20: Stata/PyStata may not drain repeated shell
        # output. The atomic marker is the authoritative success receipt.
        return 0
    except Exception as error:  # fail closed so Stata never reports a false document success
        if marker_path.exists():
            marker_path.unlink()
        print(f"DOCX_IMAGE_COMPAT_FAILED: {error}", file=sys.stderr)
        return 69


if __name__ == "__main__":
    raise SystemExit(main())
