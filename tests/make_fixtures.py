"""Синтетичні протоколи DOCX для тестів.

Жодних справжніх даних: ні реквізитів клініки, ні текстів реальних протоколів, ні пацієнтів.
Файли створюються під час запуску тестів і в репозиторій не потрапляють (див. tests/.gitignore).
"""
import os
from docx import Document

HERE = os.path.dirname(os.path.abspath(__file__))
INTRO = "Висновок по протоколу: сукупність результатів комп'ютерної томографії відповідає візуально-аналітичним ознакам:"
FINDINGS = [
    "Провівши аналіз виконаного сканування вказаних зон в аксіальних зрізах, мультиплантарних і об'ємних реформаціях виявлено:",
    "Структури основи черепа – без патологічних змін.",
    "Ретробульбарна клітковина заповнена патологічним матеріалом мʼякотканинної щільності (тестовий текст).",
    "Тестовий опис знахідки №2 для перевірки розбору протоколу.",
]


def protocol(path, header, extra_rows=(), zone="", date="", conclusion=None, doctor=None, created=None, signature=None):
    d = Document()
    import datetime
    d.core_properties.author = "Шаблон Клініки"
    d.core_properties.last_modified_by = doctor or ""
    if created:
        d.core_properties.created = created
    d.add_paragraph("Протокол КТ дослідження (тестовий)")
    t = d.add_table(rows=0, cols=2)
    for label, value in header:
        row = t.add_row().cells
        row[0].text, row[1].text = label, value
    for text in extra_rows:
        t.add_row().cells[0].text = text
    d.add_paragraph("Зона обстеження: " + zone)
    d.add_paragraph("Дата проведення і обстеження: " + date)
    for p in FINDINGS:
        d.add_paragraph(p)
    d.add_paragraph("Рис. 1")
    if conclusion:
        cell = d.add_table(rows=1, cols=1).rows[0].cells[0]
        cell.text = INTRO
        for line in conclusion:
            cell.add_paragraph(line)
    if signature:   # підпис наприкінці: таблиця «дата | Лікар …», як у справжніх протоколах
        d.add_paragraph("Увага! Висновок актуальний на момент дослідження (тестовий текст).")
        row = d.add_table(rows=1, cols=2).rows[0].cells
        row[0].text, row[1].text = signature
    d.save(os.path.join(HERE, path))


def make():
    h1 = [("ID пацієнта:", "33564732-2393"), ("Власник:", "Петренко Ірина"), ("Вид тварини:", "кішка"), ("Порода:", "Британська короткошерста"),
          ("Кличка:", "Мурка"), ("Вік:", "12 років"), ("Стать:", "female")]
    c1 = ["Новоутворення лівої носової порожнини з інвазією в ретробульбарний простір.", "Отиту лівого середнього вуха.І"]
    import datetime
    protocol("fixture_protocol.docx", h1, zone="голова, шия", date="14.11.2026", conclusion=c1,
             doctor="Тестовий Лікар", signature=("15.11.2026", "Лікар вет. медицини Тестова Т.Т."), created=datetime.datetime(2026, 11, 14, 9, 30, tzinfo=datetime.timezone.utc))
    protocol("fixture_noconcl.docx", h1, zone="голова, шия", date="14.11.2026")
    h2 = [("ID пацієнта:", "4512"), ("Власник:", "Коваль Олег"), ("Вид тварини:", "собака"), ("Порода:", ""),
          ("Кличка:", "Айк"), ("Вік:", "5 р"), ("Стать:", "male")]
    rows2 = ["Дослідження проведено на багатозрізовому спіральному комп'ютерному томографі",
             "В / в контрастування: без контрастного посилення та з контрастним (iohexol) 350мг внутрішньовенно в дозі 700мг/кг"]
    protocol("fixture_protocol2.docx", h2, rows2, zone="ОЧП.", date="25.11.2026",
             conclusion=["Новоутворення носової порожнини.", "Остеолізису верхньої щелепи."])
    # порожній шаблон: ID лише в назві файлу, вид і стать — значення за замовчуванням
    empty = [("ID пацієнта:", ""), ("Власник:", ""), ("Вид тварини:", "кішка"), ("Порода:", ""), ("Кличка:", ""), ("Вік:", ""), ("Стать:", "female")]
    protocol("33564732-2393_____.docx", empty)
    xray_protocol("fixture_xray.docx")
    dysplasia_protocol("Висновок_по_дисплазії_Test_Dog.docx")



def xray_protocol(path):
    """Синтетичний протокол рентгену (не КТ): без слів «томографія», з проєкціями й описом."""
    d = Document()
    d.add_paragraph("Протокол рентгенологічного дослідження (тестовий)")
    t = d.add_table(rows=0, cols=2)
    for label, value in [("ID пацієнта:", "RG-0048"), ("Власник:", "Тестовий Власник"), ("Вид тварини:", "собака"), ("Порода:", "Метис"),
                         ("Кличка:", "Джек"), ("Вік:", "9 р"), ("Стать:", "male")]:
        row = t.add_row().cells
        row[0].text, row[1].text = label, value
    d.add_paragraph("Зона обстеження: грудна клітка")
    d.add_paragraph("Дата проведення і обстеження: 05.12.2026")
    d.add_paragraph("Рентгенограми у правій бічній та вентродорсальній проєкціях, виконано 2 знімки.")
    d.add_paragraph("Опис: Трахея звичайного положення (тестовий текст).")
    d.add_paragraph("У каудодорсальних відділах легеневих полів — посилення інтерстиційного малюнка (тестовий текст).")
    d.add_paragraph("Діафрагма з чіткими контурами.")
    d.add_paragraph("Висновок: Ознаки інтерстиційного патерну (тестовий текст).")
    d.add_paragraph("Рекомендовано контроль через 2 тижні.")
    d.save(os.path.join(HERE, path))



def _checkbox(cell, checked):
    """Поле-галочка Word (w14:checkbox), як у бланку КСУ."""
    from lxml import etree
    W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    W14 = "http://schemas.microsoft.com/office/word/2010/wordml"
    q = lambda ns, t: "{%s}%s" % (ns, t)
    sdt = etree.Element(q(W, "sdt"), nsmap={"w": W, "w14": W14})
    pr = etree.SubElement(sdt, q(W, "sdtPr"))
    cb = etree.SubElement(pr, q(W14, "checkbox"))
    etree.SubElement(cb, q(W14, "checked")).set(q(W14, "val"), "1" if checked else "0")
    r = etree.SubElement(etree.SubElement(sdt, q(W, "sdtContent")), q(W, "r"))
    etree.SubElement(r, q(W, "t")).text = "☒" if checked else "☐"
    cell.paragraphs[0]._p.append(sdt)


def dysplasia_protocol(path):
    """Синтетичний бланк «Висновок обстеження … на дисплазію» з полями-галочками (структура як у бланку КСУ, дані вигадані)."""
    d = Document()
    d.add_paragraph("ВИСНОВОК ОБСТЕЖЕННЯ КУЛЬШОВИХ ТА ЛІКТЬОВИХ СУГЛОБІВ НА ДИСПЛАЗІЮ")
    d.add_paragraph("CONCLUSION DECISION ON HIP AND ELBOW DYSPLASIA")
    t = d.add_table(rows=4, cols=2)
    head = [("Власник / Owner: Тестовий Власник", "Cтать / Sex: male"), ("Кличка собаки / Name of the dog: Тест Пес", "Дата народження / Date of birth: 12.03.2023"),
            ("Порода / Breed: Лабрадор-ретривер", "Номер родоводу / Pedigree : UKU.0000001"), ("Мікро чіп / Microchip: 900000000000001", "Дата обстеження: 05.12.2026")]
    for i, (a, b) in enumerate(head):
        t.rows[i].cells[0].text, t.rows[i].cells[1].text = a, b
    d.add_paragraph("Лікар, що виконав дослідження : Тестовий Лікар Сертифікат №1 (тест)")

    def side_table(rows, ncols=6):
        """rows: [(підпис, L, R, підпис2, L2, R2)]; L/R: True/False/None (None — порожня клітинка)."""
        tb = d.add_table(rows=1 + len(rows), cols=ncols)
        hdr = ["", "Зліва / left", "Справа / right"] + ([""] if ncols == 7 else []) + ["", "Зліва / left", "Справа / right"]
        for i, h in enumerate(hdr[:ncols]):
            tb.rows[0].cells[i].text = h
        for ri, row in enumerate(rows, 1):
            cells = tb.rows[ri].cells
            def put(start, lab, l, r):
                cells[start].text = lab
                for j, v in ((start + 1, l), (start + 2, r)):
                    if v is not None:
                        _checkbox(cells[j], v)
            put(0, row[0], row[1], row[2])
            if len(row) > 3:
                put(ncols - 3, row[3], row[4], row[5])

    d.add_paragraph("КУЛЬШОВІ СУГЛОБИ / HIP JOINT:")
    d.add_paragraph("Краніолатеральний кут кульшової западини / Craniolateral acetabular rim")
    side_table([("Закриває голівку стегнової кістки в латерокаудальному напрямку", True, False, "Сплощений / Flattened", False, False),
                ("Незначне сплощення", False, True)])
    d.add_paragraph("Голівка стегнової кістки / Femoral head:")
    side_table([("Округлої форми / Round", True, False, "Кутоподібна/ Angular", False, False),
                ("Грибоподібна / Mushroom-shaped", False, True, "Сплощена / Flattened", False, False)])
    d.add_paragraph("Розміщення голівки стегна в кульшовій западині:")
    side_table([("Глибоке / Deep", True, False, "Підвивих / Subluxation", False, False),
                ("Ексцентричне / Eccentric", False, True, "Вивих / Luxation", False, False)])
    d.add_paragraph("Ознаки остеоартрозу:")
    side_table([("Відсутні", True, False, "Ознаки остеоартрозу", False, False), ("Незначні ознаки", False, True)])
    d.add_paragraph("Голівка стегнової кістки і ацетабулюм:")
    side_table([("Конгруентні/ Congruent", True, False, "Неконгруентні / incongruent", False, False),
                ("Дещо неконгруентні / slightly incongruent", False, True)])
    d.add_paragraph("Кут Норберга / Norberg angle: (Мінімум 105 / Minimal 105)")
    nb = d.add_table(rows=2, cols=2)
    nb.rows[0].cells[0].text, nb.rows[0].cells[1].text = "Зліва / left", "Справа / right"
    nb.rows[1].cells[0].text, nb.rows[1].cells[1].text = "106,4", "103,5"
    d.add_paragraph("СТУПІНЬ ДИСПЛАЗІЇ КУЛЬШОВИХ СУГЛОБІВ / HIP DYSPLASIA CLASSIFICATION: HD - B")
    d.add_paragraph("ЛІКТЬОВІ СУГЛОБИ / ELBOW JOINTS:")
    side_table([("", None, None, "Не проглядаэться", False, True), ("Проглядається", True, False, "блокової вирізки ліктьової кістки", True, False),
                ("Не проглядається", False, True, "ліктьового відростка", False, False)], ncols=7)
    side_table([("Відсутні", True, False, "Відсутня", True, False), ("До 2 мм;  Presence of osteophytes measuring  less than 2 mm,", False, True, "Від 2 до 5 мм", False, True),
                ("Від 2 до 5 мм / оsteophytes measuring from 2 to 5 mm", False, False, "Більше 5 мм", False, False)], ncols=7)
    fc = d.add_table(rows=4, cols=3)
    fc.rows[0].cells[1].text, fc.rows[0].cells[2].text = "Зліва / left", "Справа / right"
    for i, (lab, l, r) in enumerate([("Фрагментація медіального вінцевого відростка (FCP),", False, True), ("Остеохондроз (OCD)", False, False),
                                     ("Ізольований ліктьовий відросток (UAP)", False, False)], 1):
        fc.rows[i].cells[0].text = lab
        _checkbox(fc.rows[i].cells[1], l); _checkbox(fc.rows[i].cells[2], r)
    d.add_paragraph("СТУПІНЬ ДИСПЛАЗІЇ ЛІКТЬОВИХ СУГЛОБІВ / ELBOW DYSPLASIA CLASSIFICATION: 1 ступінь ED+")
    d.save(os.path.join(HERE, path))


if __name__ == "__main__":
    make()
    print("ok")
