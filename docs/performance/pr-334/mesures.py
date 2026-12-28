"""Relire les essais de la PR 334, sans réseau, dépendance ni exécution d'Atelier."""
import argparse
import csv
import json
import math
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "donnees"
MAIN = {
    "live": 8, "lecture": 8, "clavier": 8, "mots": 8, "science": 8, "annote": 8,
    "thought-preview": 6, "thought-open": 6, "stress1": 10, "stress2": 10,
}


def read_csv(name):
    with (DATA / name).open(encoding="utf-8", newline="") as source:
        return list(csv.DictReader(source))


def load():
    records = json.loads((DATA / "mesures.json").read_text(encoding="utf-8"))
    catalog = {s["id"]: s for s in records}
    if len(catalog) != len(records):
        raise ValueError("Deux scénarios ont le même identifiant")
    return catalog


def values(series, metric):
    index = [item[0] for item in series["items"]].index(metric)
    return [row[index] for row in series["info"]]


def medians(rows):
    return [median(column) for column in zip(*rows, strict=True)]


def decreases(rows):
    # Les deux essais de commande incluent aussi une révision intermédiaire.
    return sum(row[-1] < row[0] for row in rows)


def p95(samples):
    return sorted(samples)[math.ceil(len(samples) * 0.95) - 1]


def format_row(numbers):
    return " → ".join(f"{x:,.4f}".rstrip("0").rstrip(".").replace(",", " ").replace(".", ",")
                      for x in numbers)


def show(series, metric=None):
    print(f"\n{series['title']}  ·  {' → '.join(series['ids'])}")
    print(series["details"])
    if series.get("note"):
        print(series["note"])
    for key, name, unit in series["items"]:
        if metric and key != metric:
            continue
        rows = values(series, key)
        if series["paired"]:
            print(f"  {key} · {name}   {format_row(medians(rows))} {unit}"
                  f"   ({decreases(rows)}/{len(rows)} en baisse entre la première et la dernière version)")
        if metric or not series["paired"]:
            for label, row in zip(series["names"], rows, strict=True):
                print(f"    {name} · {label}   {format_row(row)} {unit}")
        if key == "p95Key":
            pooled = [p95([v for pair in series["keysMs"] for v in pair[side]])
                      for side in (0, 1)]
            print(f"    p95 de toutes les frappes regroupées   {format_row(pooled)} ms")


def summary(catalog):
    print("PR 334 · Linux · mesures historiques sur données synthétiques")
    for metric in ("cpu", "fullCpu"):
        rows = [r for key in MAIN for r in values(catalog[key], metric)]
        print(f"{metric} en baisse dans {decreases(rows)}/{len(rows)} paires")
    for name, metric in [("live", "cpu"), ("lecture", "cpu"), ("clavier", "cpu"),
                         ("mixte-chat", "stream"), ("commande-active", "cpu"),
                         ("commande-hidden", "cpu"), ("scindee-editions", "cpu")]:
        series = catalog[name]
        unit = next(u for k, _, u in series["items"] if k == metric)
        print(f"  {series['title']} ({' → '.join(series['ids'])})"
              f"   {format_row(medians(values(series, metric)))} {unit}")
    print("Le gain CPU en fermant un PDF pendant le flux reste incertain.")
    show(catalog["groupe"], "pss")
    releases = read_csv("retraits.csv")
    for arm, revision in zip("AB", catalog["groupe"]["ids"], strict=True):
        rows = [r for r in releases if r["arm"] == arm]
        cleared = sum(int(r["released"]) for r in rows)
        closed = sum(int(r["closed"]) for r in rows)
        print(f"  {revision} · surfaces attachées vides au retrait   {cleared}/{closed}")
    print("Aucun gain durable de PSS établi après la fermeture des onglets Zotero.")


def html(catalog):
    template = (ROOT / "tableau.html.in").read_text(encoding="utf-8")
    data = json.dumps(list(catalog.values()), ensure_ascii=False, allow_nan=False,
                      separators=(",", ":")).replace("<", "\\u003c")
    return template.replace("__DATA__", data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choices = parser.add_mutually_exclusive_group()
    choices.add_argument("--liste", action="store_true", help="identifiants, titres et mesures")
    choices.add_argument("--html", action="store_true", help="écrire le tableau autonome sur stdout")
    parser.add_argument("scenario", nargs="?")
    parser.add_argument("indicateur", nargs="?", help="détailler chaque paire ou étape")
    args = parser.parse_args()
    catalog = load()
    if args.scenario:
        if args.liste or args.html:
            parser.error("utiliser le scénario seul ou avec un indicateur")
        if args.scenario not in catalog:
            parser.error("scénario inconnu, voir --liste")
        series = catalog[args.scenario]
        keys = [k for k, _, _ in series["items"]]
        if args.indicateur and args.indicateur not in keys:
            parser.error("indicateurs disponibles — " + ", ".join(keys))
        show(series, args.indicateur)
    elif args.liste:
        for s in catalog.values():
            print(f"{s['id']}\t{s['title']}\t" + ", ".join(k for k, _, _ in s["items"]))
    elif args.html:
        print(html(catalog), end="")
    else:
        summary(catalog)


if __name__ == "__main__":
    main()
