"""Contrôles du relevé historique, indépendants de l'état courant de l'application."""
from collections import Counter
import math
from statistics import median
import unittest

from mesures import MAIN, decreases, load, medians, p95, read_csv, values


class Mesures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = load()

    def test_series(self):
        self.assertEqual(Counter(x["kind"] for x in self.data.values()), {"chat": 55, "pdf": 36})
        for key, s in self.data.items():
            with self.subTest(scenario=key):
                self.assertEqual(len(s["ids"]), 3 if key.startswith("commande-") else 2)
                self.assertEqual(len(set(s["names"])), len(s["info"]))
                self.assertEqual(len(s["names"]), len(s["info"]))
                self.assertTrue(0 <= s.get("select", 0) < len(s["info"]))
                self.assertEqual(len({m[0] for m in s["items"]}), len(s["items"]))
                for row in s["info"]:
                    self.assertEqual(len(row), len(s["items"]))
                    for point in row:
                        self.assertEqual(len(point), len(s["ids"]))
                        self.assertTrue(all(math.isfinite(v) and v >= 0 for v in point))

    def test_cpu(self):
        for metric in ("cpu", "fullCpu"):
            rows = []
            for key, size in MAIN.items():
                s = self.data[key]
                self.assertEqual(s["ids"], ["e797dc68", "3301c28e"])
                self.assertEqual(len(s["info"]), size)
                rows.extend(values(s, metric))
            self.assertEqual((decreases(rows), len(rows)), (79, 80))
        self.assertEqual([round(n, 2) for n in medians(values(self.data["live"], "cpu"))], [8.97, 6.92])
        for phase, expected in [("active", [1.65, 2.07, 0.07]), ("hidden", [0.185, 2.23, 0.20])]:
            s = self.data["commande-" + phase]
            self.assertEqual(s["ids"], ["e797dc68", "8208f369", "3301c28e"])
            self.assertEqual([round(v, 3) for v in medians(values(s, "cpu"))], expected)
        self.assertEqual(decreases([[1, 0, 2], [1, 0, 1], [1, 2, 0]]), 1)

    def test_mixed_replay(self):
        s = self.data["mixte-chat"]
        rows = values(s, "stream")
        self.assertEqual(decreases(rows), 4)
        before = rows.copy()
        before[3] = s["originalRound4"][[m[0] for m in s["items"]].index("stream")]
        self.assertGreater(*medians(rows))
        self.assertLess(*medians(before))

    def test_latency_per_trial_and_pooled(self):
        for name, size, expected in [("clavier", 45, [62.4, 54]), ("stress1", 34, [112.3, 91]),
                                     ("stress2", 34, [71.3, 52.3])]:
            s = self.data[name]
            pooled = [[], []]
            for pair, row in zip(s["keysMs"], values(s, "p95Key"), strict=True):
                self.assertEqual([p95(run) for run in pair], row)
                for result, sample in zip(pooled, pair, strict=True):
                    self.assertEqual(len(sample), size)
                    result.extend(sample)
            self.assertEqual([p95(run) for run in pooled], expected)

    def test_zotero(self):
        snapshots = read_csv("zotero.csv")
        releases = read_csv("retraits.csv")
        self.assertEqual(len(releases), 24)
        self.assertEqual(len(snapshots), 12 * (14 + 27))
        for key, batch, lots, order in [("groupe", 8, 5, "ABBA"), ("seul", 1, 10, "BAAB")]:
            s = self.data[key]
            times = ["repos6", "repos16"] + (["repos35", "repos65", "repos125"] if batch == 1 else [])
            labels = ["base"] + [f"{phase}-{n}" for n in range(1, lots + 1)
                                 for phase in ("ouvert", "lot")] + times + ["fin"]
            for i, arm in enumerate(order * 3, 1):
                trial = (key, arm, str(i))

                def same_run(r):
                    return (r["case"], r["arm"], r["run"]) == trial

                release, = filter(same_run, releases)
                total = batch * lots
                self.assertEqual([int(release[k]) for k in ("read", "closed", "released", "errors")],
                                 [total, total, total if arm == "B" else 0, 0])
                rows = list(filter(same_run, snapshots))
                self.assertEqual([r["label"] for r in rows], labels)
                for r in rows:
                    self.assertEqual(r["forced"], str(r["label"] == "fin"))
                    if r["label"] in ("repos16", "repos125", "fin"):
                        self.assertEqual((r["seen"], r["live"]), (str(total), "0"))
                    if not r["label"].startswith("ouvert-"):
                        self.assertEqual([r[k] for k in ("tabs", "readers", "workers")], ["0"] * 3)

            # Les deux phases répétées agrègent tous les lots. Les relevés
            # à partir de 6 s ne suivent que la dernière fermeture du navigateur.
            phases = ["base", "ouvert", "lot", *times, "fin"]
            for phase, row in zip(phases, s["info"], strict=True):
                for (field, _, _), pair in zip(s["items"], row, strict=True):
                    for arm, recorded in zip("AB", pair, strict=True):
                        observations = [float(r[field]) for r in snapshots if r["case"] == key
                                        and r["arm"] == arm and r["label"].split("-")[0] == phase]
                        self.assertEqual(recorded, round(median(observations), 4))

    def test_independent_reader_cases(self):
        for name in ("grille-repos", "grilletex-repos"):
            self.assertEqual(values(self.data[name], "workers"), [[1, 0]] * 12)
        self.assertEqual(values(self.data["garde-1"], "docs"), [[1, 0]] * 12)
        self.assertEqual(values(self.data["scindee-editions"], "notes"), [[288, 3]] * 8)


if __name__ == "__main__":
    unittest.main()
