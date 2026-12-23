"""Draws shots/sheet.png: a made-up spreadsheet app ("Ledger") with an Insert ribbon, a formula bar and
some sales data. It stands in for a real program's screenshot in the tests. Run: python3 make-screenshot.py"""
from PIL import Image, ImageDraw, ImageFont

W, H = 1920, 1080
img = Image.new("RGB", (W, H), "#ffffff")
d = ImageDraw.Draw(img)
F = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
font = lambda s, b=False: ImageFont.truetype(FB if b else F, s)

# menu tabs
d.rectangle([0, 0, W, 56], fill="#1f6f43")
x = 24
for i, t in enumerate(["File", "Home", "Insert", "Formulas", "Data", "Review", "View"]):
    f = font(22, True)
    w = d.textlength(t, font=f)
    if t == "Insert":
        d.rectangle([x - 14, 8, x + w + 14, 56], fill="#f3f3f3")
        d.text((x, 18), t, font=f, fill="#1f6f43")
    else:
        d.text((x, 18), t, font=f, fill="#ffffff")
    x += w + 44

# ribbon (Insert)
d.rectangle([0, 56, W, 200], fill="#f3f3f3")
d.line([0, 200, W, 200], fill="#d0d0d0", width=2)
x = 30
for label, col in [("PivotTable", "#2b7cd3"), ("Table", "#2b7cd3"), ("Pictures", "#c2410c"), ("Shapes", "#7c3aed"),
                   ("Charts", "#15803d"), ("Sparklines", "#0e7490"), ("Slicer", "#b45309")]:
    f = font(20)
    w = max(90, d.textlength(label, font=f) + 30)
    d.rounded_rectangle([x + w / 2 - 28, 74, x + w / 2 + 28, 130], radius=8, fill=col)
    d.text((x + (w - d.textlength(label, font=f)) / 2, 142), label, font=f, fill="#222222")
    x += w + 26
d.text((30, 176), "Tables", font=font(15), fill="#777777")

# name box and formula bar
d.rectangle([0, 200, W, 256], fill="#ffffff")
d.rectangle([14, 212, 150, 246], outline="#c8c8c8", width=2)
d.text((26, 217), "C14", font=font(20), fill="#222222")
d.text((176, 214), "fx", font=font(22, True), fill="#666666")
d.rectangle([220, 212, W - 20, 246], outline="#c8c8c8", width=2)
d.line([0, 256, W, 256], fill="#d0d0d0", width=2)

# grid
top, rowh, left, colw = 256, 44, 60, 220
cols = "ABCDEFGH"
d.rectangle([0, top, W, top + rowh], fill="#efefef")
for i, c in enumerate(cols):
    cx = left + i * colw
    d.text((cx + colw / 2 - 7, top + 10), c, font=font(19, True), fill="#555555")
    d.line([cx, top, cx, H], fill="#dcdcdc", width=1)
data = [["Region", "Month", "Sales"], ["Lagos", "January", "12,400"], ["Abuja", "January", "9,850"], ["Kano", "January", "7,300"],
        ["Lagos", "February", "13,100"], ["Abuja", "February", "10,200"], ["Kano", "February", "6,900"], ["Lagos", "March", "14,050"],
        ["Abuja", "March", "11,400"], ["Kano", "March", "7,750"], ["Lagos", "April", "15,200"], ["Abuja", "April", "10,900"], ["Kano", "April", "8,100"]]
for r in range(1, 18):
    y = top + r * rowh
    d.line([0, y, W, y], fill="#dcdcdc", width=1)
    d.rectangle([0, y, left, y + rowh], fill="#efefef")
    d.text((18, y + 11), str(r), font=font(18), fill="#555555")
    if r - 1 < len(data):
        for ci, v in enumerate(data[r - 1]):
            f = font(20, r == 1)
            tx = left + ci * colw + 14 if ci < 2 else left + ci * colw + colw - 14 - d.textlength(v, font=f)
            d.text((tx, y + 10), v, font=f, fill="#111111")
d.line([left, top, left, H], fill="#bdbdbd", width=2)
# the active cell C14
c14 = [left + 2 * colw, top + 14 * rowh, left + 3 * colw, top + 15 * rowh]
d.rectangle(c14, outline="#1f6f43", width=3)
img.save("shots/sheet.png", optimize=False)
print("shots/sheet.png", img.size)
