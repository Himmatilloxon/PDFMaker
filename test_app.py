"""Self-check for the window logic: python test_app.py (runs hidden, touches no real user folders)."""

import os
import tempfile
import time
from pathlib import Path

os.environ["QT_QPA_PLATFORM"] = "offscreen"

import pymupdf
from PIL import Image
from PySide6.QtCore import QPoint, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

import app
import convert as core

qa = QApplication([])


def pump(n=10):
    for _ in range(n):
        qa.processEvents()
        time.sleep(0.01)


def wait(w):
    while w.worker and w.worker.isRunning():
        pump(1)
    pump()


with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    src = pymupdf.open()
    for _ in range(3):
        src.new_page(width=core.A4[0], height=core.A4[1])
    src.save(tmp / "doc.pdf")
    src.close()

    app.STAMP_DIR = tmp / "stamps"  # never touch the user's real stamp library
    w = app.MainWindow()
    w.resize(1200, 800)
    w.show()
    lib = w.library
    assert lib.root == app.STAMP_DIR
    Image.new("RGBA", (300, 300), (30, 70, 200, 255)).save(lib.root / "General" / "seal.png")
    lib.reload_folders()
    lib.stamps.setCurrentRow(0)

    w.add_files([str(tmp / "doc.pdf")])
    wait(w)
    assert w.pages.count() == 3 and w.statusBar().currentMessage() == "3 pages"
    page, v = w.all_pages()[0], w.view

    # place, move with the mouse, resize with the corner handle; the size is remembered
    lib.place_current()
    st = page.stamps[0]
    assert abs(st.w - 0.25) < 0.002  # default width: a quarter of A4
    r = v.page_rect()
    c = v.stamp_rect(st).center().toPoint()
    x0, y0 = st.x, st.y
    QTest.mousePress(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, c)
    QTest.mouseMove(v, c + QPoint(100, 120))
    QTest.mouseRelease(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, c + QPoint(100, 120))
    assert abs((st.x - x0) * r.width() - 100) < 2 and abs((st.y - y0) * r.height() - 120) < 2
    h = v.handle_rect(st).center().toPoint()
    width_px = st.w * r.width()
    QTest.mousePress(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, h)
    QTest.mouseMove(v, h - QPoint(40, 40))
    QTest.mouseRelease(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, h - QPoint(40, 40))
    assert abs(width_px - st.w * r.width() - 80) < 3, "corner moved 40px toward the centre of a square stamp"
    assert lib.sizes == {"General/seal.png": round(st.w * w.page_pt, 1)}, "size is saved in points"
    lib.place_current()
    assert abs(page.stamps[1].w - st.w) < 1e-3, "next placement should reuse the size"

    # rotate with the top handle: drag it to the right of the centre = 90 degrees, Shift snaps
    v.selected = st
    c = v.stamp_rect(st).center()
    top = v.turn(st).map(v.rotate_rect(st).center()).toPoint()
    QTest.mousePress(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier, top)
    QTest.mouseMove(v, (c + c.__class__(60, 3)).toPoint())
    QTest.mouseRelease(v, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.ShiftModifier, (c + c.__class__(60, 3)).toPoint())
    assert abs(st.angle - 90) < 4, st.angle
    v.set_angle(st, 30)
    QTest.keyClick(v, Qt.Key.Key_BracketRight)
    assert st.angle == 31 and w.statusBar().currentMessage() == "Stamp angle: 31°"
    assert v.stamp_at(v.stamp_rect(st).center()) is st
    v.set_angle(st, 0)
    v.selected = page.stamps[1]  # Delete below removes the second stamp

    # Delete: with a stamp selected in the preview it removes the stamp, never pages
    v.setFocus()
    w.delete_selected()
    assert len(page.stamps) == 1 and w.pages.count() == 3
    # ...and with focus anywhere else (e.g. the stamp library) it removes nothing
    w.pages.selectAll()
    lib.stamps.setFocus()
    w.delete_selected()
    assert w.pages.count() == 3, "Del outside the page list must not delete pages"

    # a stamp near the bottom stays inside the page after the page is rotated
    w.pages.clearSelection()
    w.pages.setCurrentRow(0)
    w.pages.item(0).setSelected(True)
    v.place(st, 0.4, 0.9)
    w.rotate(90)
    height = v.stamp_rect(st).height() / v.page_rect().height()
    assert 0 <= st.y and st.y + height <= 1 + 1e-6 and st.x + st.w <= 1 + 1e-6

    # the saved PDF has the stamp on page 1 only
    out = tmp / "out.pdf"
    core.build(w.all_pages(), w.settings(), out)
    doc = pymupdf.open(out)
    pm = doc[0].get_pixmap(dpi=40)
    cx, cy = int((st.x + st.w / 2) * pm.width), int((st.y + height / 2) * pm.height)
    r_, g, b = pm.pixel(cx, cy)
    assert b > 150 and r_ < 80, f"stamp not where it was placed: {(r_, g, b)}"
    assert pymupdf.open(out)[1].get_pixmap(dpi=40).pixel(cx % 100, cy % 100) == (255, 255, 255)
    doc.close()

    # a stamp remembered on A4 comes out the same real size on an A3 page
    a3 = pymupdf.open()
    a3.new_page(width=core.A4[1], height=core.A4[0] * 2)
    a3.save(tmp / "a3.pdf")
    a3.close()
    w.add_files([str(tmp / "a3.pdf")])
    wait(w)
    w.pages.setCurrentRow(w.pages.count() - 1)
    pump()
    lib.place_current()
    big = w.all_pages()[-1].stamps[0]
    assert abs(big.w * w.page_pt - lib.size_of(big.path)) < 2, "same width in points on A3"
    assert abs(big.w - st.w * core.A4[0] / core.A4[1]) < 0.003

    # Ctrl+drop a signature photo: stamped with the paper removed, library folder untouched
    photo = Image.new("RGB", (600, 240), (200, 195, 180))
    photo.paste((20, 40, 160), (60, 100, 540, 130))
    photo.save(tmp / "sig.jpg")
    before = sorted(lib.root.rglob("*"))
    w.quick_stamp([str(tmp / "sig.jpg"), str(tmp / "a3.pdf")], 0.5, 0.5)
    quick = w.all_pages()[-1].stamps[-1]
    assert len(w.all_pages()[-1].stamps) == 2 and sorted(lib.root.rglob("*")) == before
    with Image.open(quick.path) as im:
        assert im.getpixel((10, 10))[3] == 0 and im.getpixel((300, 115))[3] == 255
    w.view.stamp_resized.emit(quick)
    assert app.QUICK_KEY in lib.sizes, "quick stamps share one remembered size"

    # Delete in the page list removes pages; Clear all empties everything and unlocks the file
    w.pages.setFocus()
    w.pages.clearSelection()
    w.pages.item(2).setSelected(True)
    w.delete_selected()
    pump()
    assert w.pages.count() == 3 and w.statusBar().currentMessage() == "3 pages"
    w.pages.clear()
    pump()
    assert w.statusBar().currentMessage() == "No pages yet" and v.pix is None
    (tmp / "doc.pdf").unlink()  # fails on Windows if the app still holds the PDF open

    w.close()
    core._cleanup()

print("ok")
