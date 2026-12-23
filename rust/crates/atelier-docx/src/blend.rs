//! La forme d'un tableau comparé (`compare`) : celle qu'il a après, où les
//! rangées parties reprennent leur place, avec la forme qu'elles avaient.

use crate::tables::{Cell, Row, Table};

/// Une rangée du résultat, d'après la rangée d'un des deux états.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Source {
    /// De l'état d'avant ; sinon, de celui d'après.
    pub old: bool,
    pub row: usize,
    /// Le changement qui l'a fait venir ou partir.
    pub rev: Option<u32>,
}

/// Le tableau que font ces rangées, dans l'ordre. Deux grilles différentes se
/// réunissent : chaque cellule garde ses bords.
pub(crate) fn blend(old: &Table, new: &Table, rows: &[Source]) -> Table {
    let used = |side: bool| rows.iter().any(|s| s.old == side);
    let lines = |t: &Table, side: bool| if used(side) { edges(&t.grid) } else { Vec::new() };
    let (all, was, now) = union(&lines(old, true), &lines(new, false));
    let base = if used(false) { new } else { old };
    let mut out = Table { grid: all.windows(2).map(|w| w[1] - w[0]).collect(), rows: Vec::with_capacity(rows.len()), looks: Vec::new(), ..base.clone() };
    for (k, s) in rows.iter().enumerate() {
        let (table, at) = if s.old { (old, &was) } else { (new, &now) };
        let Some(row) = table.rows.get(s.row) else { continue };
        let follows = |n: usize, by: usize| rows.get(n).is_some_and(|x| x.old == s.old && x.row == s.row + by);
        // Les rangées d'à côté dans le même tableau : une fusion ne passe pas
        // par-dessus une rangée de l'autre état.
        let below = (1..).take_while(|n| follows(k + n, *n)).count();
        let above = k > 0 && s.row > 0 && rows[k - 1].old == s.old && rows[k - 1].row + 1 == s.row;
        let line = |col: usize| at.get(col).or(at.last()).copied().unwrap_or(0);
        let mut col = row.before;
        let cells = row.cells.iter().map(|c| {
            let (from, to) = (col, col + c.cols);
            col = to;
            let look = table.looks.get(c.look).map_or(0, |look| {
                out.looks.iter().position(|l| l == look).unwrap_or_else(|| {
                    out.looks.push(look.clone());
                    out.looks.len() - 1
                })
            });
            let rows = if c.rows == 0 && above { 0 } else { reach(table, s.row, from).min(below + 1) };
            Cell { cols: line(to).saturating_sub(line(from)).max(1), rows, look }
        });
        let cells = cells.collect();
        out.rows.push(Row { before: line(row.before), rev: s.rev, cells, ..row.clone() });
    }
    out
}

/// Où passent les traits verticaux d'une grille.
fn edges(grid: &[f32]) -> Vec<f32> {
    std::iter::once(0.0).chain(grid.iter().scan(0.0, |x, w| { *x += w; Some(*x) })).collect()
}

/// Deux suites de traits en une, et la place qu'y prend chacun.
fn union(a: &[f32], b: &[f32]) -> (Vec<f32>, Vec<usize>, Vec<usize>) {
    let (mut all, mut x, mut y) = (Vec::new(), Vec::new(), Vec::new());
    while x.len() < a.len() || y.len() < b.len() {
        let (p, q) = (a.get(x.len()).copied(), b.get(y.len()).copied());
        let same = p.zip(q).is_some_and(|(p, q)| (p - q).abs() < 1.0);
        let first = same || q.is_none() || p.zip(q).is_some_and(|(p, q)| p < q);
        all.push(if first { p } else { q }.unwrap_or_default());
        if first {
            x.push(all.len() - 1);
        }
        if same || !first {
            y.push(all.len() - 1);
        }
    }
    (all, x, y)
}

/// Rangées que couvre, à partir de `row`, la cellule de la colonne `col`.
fn reach(t: &Table, row: usize, col: usize) -> usize {
    let head = (0..=row).rev().find_map(|r| {
        let mut at = t.rows[r].before;
        let cell = t.rows[r].cells.iter().find(|c| { at += c.cols; at - c.cols == col })?;
        (cell.rows > 0).then_some((r, cell.rows))
    });
    head.map_or(1, |(r, n)| (r + n).saturating_sub(row).max(1))
}

/// La même forme, rangée pour rangée et cellule pour cellule, mais pas la
/// même allure : largeurs, bordures, trames, alignement, hauteurs.
pub(crate) fn restyled(old: &Table, new: &Table) -> bool {
    let build = |t: &Table| t.rows.iter().map(|r| (r.before, r.cells.iter().map(|c| (c.cols, c.rows)).collect::<Vec<_>>())).collect::<Vec<_>>();
    if old.grid.len() != new.grid.len() || build(old) != build(new) {
        return false;
    }
    let dress = |t: &Table| (t.align, t.style.clone(), t.rows.iter().map(|r| (r.height, r.exact, r.header, r.whole)).collect::<Vec<_>>());
    let looks = |t: &Table| t.rows.iter().flat_map(|r| &r.cells).map(|c| t.looks.get(c.look).cloned()).collect::<Vec<_>>();
    let moved = |a: f32, b: f32| (a - b).abs() >= 1.0;
    dress(old) != dress(new) || looks(old) != looks(new) || moved(old.indent, new.indent) || old.grid.iter().zip(&new.grid).any(|(a, b)| moved(*a, *b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::CellLook;

    /// `"2 1"` : une cellule de deux colonnes, une d'une ; `"1/2"` : deux
    /// rangées ; `"1/0"` : couverte.
    fn table(grid: &[f32], rows: &[&str]) -> Table {
        let cell = |c: &str| {
            let (cols, rows) = c.split_once('/').unwrap_or((c, "1"));
            Cell { cols: cols.parse().unwrap(), rows: rows.parse().unwrap(), look: 0 }
        };
        let row = |r: &&str| Row { height: None, exact: false, header: false, whole: false, before: 0, rev: None, cells: r.split(' ').map(cell).collect() };
        let look = CellLook { top: None, right: None, bottom: None, left: None, fill: None, valign: None, pad: [grid.len() as f32; 4] };
        Table { grid: grid.to_vec(), rows: rows.iter().map(row).collect(), looks: vec![look], ..Table::default() }
    }

    fn told(t: &Table) -> Vec<String> {
        t.rows.iter().map(|r| r.cells.iter().map(|c| if c.rows == 1 { c.cols.to_string() } else { format!("{}/{}", c.cols, c.rows) }).collect::<Vec<_>>().join(" ")).collect()
    }

    fn from(rows: &[i32]) -> Vec<Source> {
        rows.iter().map(|r| Source { old: *r < 0, row: (r.unsigned_abs() as usize) - 1, rev: (*r < 0).then_some(7) }).collect()
    }

    #[test]
    fn la_grille_reste_celle_d_apres_quand_rien_n_est_parti() {
        let (old, new) = (table(&[50.0, 50.0, 50.0], &["1 1 1"]), table(&[60.0, 90.0], &["1 1", "2"]));
        let t = blend(&old, &new, &from(&[1, 2]));
        assert_eq!((t.grid.as_slice(), told(&t)), ([60.0, 90.0].as_slice(), vec!["1 1".to_string(), "2".into()]));
        assert_eq!(t.looks, new.looks);
    }

    #[test]
    fn une_rangee_partie_garde_ses_bords_dans_une_autre_grille() {
        let (old, new) = (table(&[50.0, 50.0, 50.0], &["1 1 1", "1 1 1"]), table(&[50.4, 100.0], &["1 1"]));
        let t = blend(&old, &new, &from(&[1, -2]));
        assert_eq!(t.grid.len(), 3, "le trait d'avant à 100 s'ajoute, celui à 50 est le même : {:?}", t.grid);
        assert_eq!(told(&t), ["1 2", "1 1 1"]);
        assert_eq!((t.rows[0].rev, t.rows[1].rev), (None, Some(7)));
        assert_eq!((t.looks.len(), t.rows[1].cells[0].look), (2, 1), "chaque rangée garde son allure");
    }

    #[test]
    fn une_fusion_s_arrete_ou_l_autre_etat_s_intercale() {
        let (old, new) = (table(&[50.0, 50.0], &["1 1", "1 1", "1 1"]), table(&[50.0, 50.0], &["1/3 1", "1/0 1", "1/0 1"]));
        assert_eq!(told(&blend(&old, &new, &from(&[1, 2, 3]))), ["1/3 1", "1/0 1", "1/0 1"]);
        assert_eq!(told(&blend(&old, &new, &from(&[1, -2, 2, 3]))), ["1 1", "1 1", "1/2 1", "1/0 1"]);
        // La rangée partie était au milieu d'une fusion : elle redevient entière.
        assert_eq!(told(&blend(&new, &old, &from(&[1, -2, 3]))), ["1 1", "1 1", "1 1"]);
        assert_eq!(told(&blend(&new, &old, &from(&[-2, -3]))), ["1/2 1", "1/0 1"]);
    }

    #[test]
    fn une_autre_allure_se_signale_pas_une_autre_forme() {
        let old = table(&[50.0, 50.0], &["1 1"]);
        assert!(!restyled(&old, &old) && !restyled(&old, &table(&[50.3, 50.0], &["1 1"])));
        assert!(restyled(&old, &table(&[70.0, 50.0], &["1 1"])));
        assert!(!restyled(&old, &table(&[70.0, 50.0], &["1 1", "1 1"])), "une rangée de plus se voit déjà");
        let mut other = old.clone();
        other.looks[0].fill = Some("D9E2F3".into());
        assert!(restyled(&old, &other));
    }
}
