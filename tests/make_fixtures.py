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


if __name__ == "__main__":
    make()
    print("ok")
