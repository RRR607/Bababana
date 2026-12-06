"""Синтетичний зашифрований графік (schedule.enc) для тестів — вигадані лікарі, формат як у сайту графіка:
SCH1 + сіль(16) + iv(12) + AES-GCM(xlsx), ключ PBKDF2-SHA256 600 000 ітерацій."""
import datetime, io, os
from openpyxl import Workbook
from openpyxl.styles import PatternFill
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

PASSWORD = "testpass"
WD = ["пн", "вт", "ср", "чт", "пт", "сб", "нд"]
MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"]


def block(ws, row, year, month, doctors):
    days = (datetime.date(year + (month == 12), month % 12 + 1, 1) - datetime.timedelta(days=1)).day
    ws.cell(row, 1, MONTHS[month - 1])
    for d in range(1, days + 1):
        ws.cell(row, d + 1, WD[datetime.date(year, month, d).weekday()])
        ws.cell(row + 1, d + 1, d)
    ws.cell(row + 2, 1, "Лікарі:")
    r = row + 3
    for name, cells in doctors:
        ws.cell(r, 1, name)
        for d, (color, text) in cells.items():
            c = ws.cell(r, d + 1, text or None)
            if color:
                c.fill = PatternFill("solid", fgColor="FF" + color)
        r += 1
    return r + 1


def workbook():
    wb = Workbook()
    ws = wb.active; ws.title = "Генезис 2026"
    r = block(ws, 1, 2026, 11, [("Альошина В.С.", {3: ("92D050", ""), 20: ("000000", "ніч")}),
                                 ("Семенець А.", {5: ("00B0F0", "")})])
    block(ws, r, 2026, 12, [
        ("Альошина В.С.", {1: ("92D050", ""), 2: ("000000", "ніч"), 4: ("FFFF00", ""), 10: ("FFC000", "конф")}),
        ("Семенець А.", dict([(3, ("00B0F0", ""))] + [(d, ("BFBFBF", "відпустка" if d == 22 else "")) for d in range(22, 32)])),
        ("Мельник І.", {6: ("92D050", "")}),
    ])
    w2 = wb.create_sheet("ТРІНІТІ 2026")
    block(w2, 1, 2026, 12, [("Коваль О.", {1: ("C00000", "триніті")}),
                            ("Альошина В.С.", {1: ("FF0000", ""), 5: ("7030A0", "")})])
    buf = io.BytesIO(); wb.save(buf)
    return buf.getvalue()


def encrypt(data, password=PASSWORD):
    salt, iv = os.urandom(16), os.urandom(12)
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=600000).derive(password.encode())
    return b"SCH1" + salt + iv + AESGCM(key).encrypt(iv, data, None)


def make():
    return encrypt(workbook())


if __name__ == "__main__":
    open("/tmp/schedule.enc", "wb").write(make())
    print("ok")
