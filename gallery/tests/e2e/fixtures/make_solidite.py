"""Fixture e2e `solidite.docx` : un manuscrit entièrement inventé (lac, relevés
et relectrice fictifs), long d'une dizaine de feuilles, avec ce qui fait bouger
une page : suivis, commentaires en marge, listes à puces et numérotées à deux
niveaux, tableau. Outil de test, à relancer seulement si la fixture change :

    python3 gallery/tests/e2e/fixtures/make_solidite.py \
        gallery/tests/e2e/fixtures/solidite.docx
"""
import sys, zipfile

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
WHO, WHEN = 'Marie Roy', '2026-12-01T10:00:00Z'

PHRASES = [
    "Le lac Imaginaire occupe une cuvette fermée, sans émissaire connu, à mille deux cents mètres d'altitude.",
    "Nous avons relevé le niveau de l'eau chaque matin, pendant trois étés, à une échelle fixée dans la roche.",
    "Une seconde échelle, placée sur la rive nord, sert à corriger l'effet du vent sur la surface.",
    "Les deux séries diffèrent rarement de plus de deux centimètres, et jamais plus de trois jours de suite.",
    "La baisse commence toujours dans la première semaine de juillet, quel que soit le niveau atteint au printemps.",
    "Elle ralentit après les orages, puis reprend à la même vitesse dès le retour du beau temps.",
    "Un bilan simple, pluie moins évaporation, explique la moitié de cette baisse.",
    "L'autre moitié demande une perte par le fond, constante d'un été à l'autre.",
    "Des traceurs versés au large ressortent dans une source de la vallée voisine après onze jours.",
    "Cette durée suppose un conduit étroit, long d'environ quatre kilomètres.",
    "Nous comparons ensuite ces valeurs à celles de six lacs voisins, tous reliés à un ruisseau.",
    "Aucun d'eux ne montre de perte par le fond, ce qui écarte une erreur commune aux instruments.",
    "Le calcul reste sensible à la température de l'eau, mesurée à une seule profondeur.",
    "Une chaîne de capteurs, posée l'été prochain, donnera le profil complet.",
]

def esc(t): return t.replace('&', '&amp;').replace('<', '&lt;')
def run(t, rpr='', tag='t'): return f'<w:r>{f"<w:rPr>{rpr}</w:rPr>" if rpr else ""}<w:{tag} xml:space="preserve">{esc(t)}</w:{tag}></w:r>'
def text(k, n): return ' '.join(PHRASES[(k + j) % len(PHRASES)] for j in range(n))

COL = '<w:gridCol w:w="3000"/>'
seq = {'rev': 100, 'com': 0}
comments = []
def ins(t): seq['rev'] += 1; return f'<w:ins w:id="{seq["rev"]}" w:author="{WHO}" w:date="{WHEN}">{run(t)}</w:ins>'
def gone(t): seq['rev'] += 1; return f'<w:del w:id="{seq["rev"]}" w:author="{WHO}" w:date="{WHEN}">{run(t, tag="delText")}</w:del>'
def note(t, about):
    k = seq['com']; seq['com'] += 1
    comments.append(f'<w:comment w:id="{k}" w:author="{WHO}" w:date="{WHEN}" w:initials="MR"><w:p>{run(about)}</w:p></w:comment>')
    return f'<w:commentRangeStart w:id="{k}"/>{run(t)}<w:commentRangeEnd w:id="{k}"/><w:r><w:commentReference w:id="{k}"/></w:r>'
def para(inner, style='', ppr=''):
    s = f'<w:pStyle w:val="{style}"/>' if style else ''
    return f'<w:p>{f"<w:pPr>{s}{ppr}</w:pPr>" if s or ppr else ""}{inner}</w:p>'
def item(t, num, lvl=0): return para(run(t), 'ListParagraph', f'<w:numPr><w:ilvl w:val="{lvl}"/><w:numId w:val="{num}"/></w:numPr>')
def cell(t): return f'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>{para(run(t) if t else "")}</w:tc>'

body = [para(run('Le niveau du lac Imaginaire baisse chaque été'), 'Title')]
for s in range(1, 6):
    body.append(para(run(f'Partie {s}'), 'Heading1'))
    for q in range(4):
        k = s * 5 + q * 3
        inner = run(text(k, 3) + ' ')
        if q == 0: inner += gone(text(k + 3, 2) + ' ')
        if q == 1: inner += ins(text(k + 4, 1) + ' ')
        if q == 2: inner += note(PHRASES[(k + 5) % len(PHRASES)], f'Remarque {s} : à préciser, avec une valeur.') + run(' ')
        body.append(para(inner + run(text(k + 6, 2))))
    if s == 2:
        body.append(para(run('Le matériel tient dans un seul sac.'), 'Heading2'))
        body += [item('Une échelle graduée au centimètre', 1), item('Un thermomètre à sonde', 1), item('Deux flotteurs', 1, 1), item('Un carnet étanche', 1)]
        body.append(para(run('Chaque relevé suit les mêmes étapes, dans le même ordre.')))
        body += [item('Lire l’échelle du sud', 2), item('Lire l’échelle du nord', 2), item('Noter le vent', 2)]
        body.append(para(run(text(3, 2))))
    if s == 3:
        rows = [['Été', 'Baisse (cm)', 'Pluie (mm)'], ['Premier', '41', '118'], ['Deuxième', '44', '97'], ['Troisième', '39', '']]
        grid = ''.join('<w:tr>' + ''.join(cell(c) for c in r) + '</w:tr>' for r in rows)
        edge = ''.join(f'<w:{e} w:val="single" w:sz="4" w:space="0" w:color="auto"/>' for e in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
        body.append(f'<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>{edge}</w:tblBorders></w:tblPr><w:tblGrid>{COL * 3}</w:tblGrid>{grid}</w:tbl>')
        body.append(para(run(text(8, 2))))
body.append('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>')

def level(k, fmt, mark): return f'<w:lvl w:ilvl="{k}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="{mark}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{720 * (k + 1)}" w:hanging="360"/></w:pPr></w:lvl>'
numbering = (f'{HEAD}<w:numbering {W}>'
    f'<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>{level(0, "bullet", "•")}{level(1, "bullet", "–")}{level(2, "bullet", "•")}</w:abstractNum>'
    f'<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>{level(0, "decimal", "%1.")}{level(1, "lowerLetter", "%2.")}{level(2, "lowerRoman", "%3.")}</w:abstractNum>'
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
def style(i, name, ppr='', rpr='', based=True, follow=''):
    base = ('<w:basedOn w:val="Normal"/>' if based else '') + (f'<w:next w:val="{follow}"/>' if follow else '')
    first = '' if based else ' w:default="1"'
    return f'<w:style w:type="paragraph" w:styleId="{i}"{first}><w:name w:val="{name}"/>{base}<w:qFormat/><w:pPr>{ppr}</w:pPr><w:rPr>{rpr}</w:rPr></w:style>'
styles = (f'{HEAD}<w:styles {W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>'
    + style('Normal', 'Normal', '<w:spacing w:after="160" w:line="480" w:lineRule="auto"/>', based=False)
    + style('Title', 'Title', '<w:spacing w:after="240"/>', '<w:b/><w:sz w:val="36"/>', follow='Normal')
    + style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="28"/>', follow='Normal')
    + style('Heading2', 'heading 2', '<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="24"/>', follow='Normal')
    + style('ListParagraph', 'List Paragraph', '<w:spacing w:after="0"/><w:ind w:left="720"/><w:contextualSpacing/>') + '</w:styles>')

CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
parts = {
    '[Content_Types].xml': f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + ''.join(f'<Override PartName="/word/{n}.xml" ContentType="{CT}.{t}+xml"/>' for n, t in (('document', 'document.main'), ('styles', 'styles'), ('numbering', 'numbering'), ('comments', 'comments'))) + '</Types>',
    '_rels/.rels': f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + ''.join(f'<Relationship Id="rId{k}" Type="{REL}/{n}" Target="{n}.xml"/>' for k, n in enumerate(('styles', 'numbering', 'comments'), 1)) + '</Relationships>',
    'word/document.xml': f'{HEAD}<w:document {W}><w:body>{"".join(body)}</w:body></w:document>',
    'word/styles.xml': styles,
    'word/numbering.xml': numbering,
    'word/comments.xml': f'{HEAD}<w:comments {W}>{"".join(comments)}</w:comments>',
}
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    for name, data in parts.items():
        info = zipfile.ZipInfo(name, date_time=(2026, 12, 22, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data.encode('utf-8'))
