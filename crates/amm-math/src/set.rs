//! Outcome sets: 256-bit bitmaps over the states of a cluster.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct OutcomeSet(pub [u64; 4]);

impl OutcomeSet {
    pub const EMPTY: Self = Self([0; 4]);

    /// Every state of an n-state cluster.
    pub fn full(n: usize) -> Self {
        let mut s = Self::EMPTY;
        for w in 0..n {
            s.insert(w);
        }
        s
    }

    pub fn from_states(states: &[usize]) -> Self {
        let mut s = Self::EMPTY;
        for &w in states {
            s.insert(w);
        }
        s
    }

    #[inline(always)]
    pub fn contains(&self, w: usize) -> bool {
        (self.0[w >> 6] >> (w & 63)) & 1 == 1
    }

    #[inline(always)]
    pub fn insert(&mut self, w: usize) {
        self.0[w >> 6] |= 1 << (w & 63);
    }

    pub fn and(&self, o: &Self) -> Self {
        Self([self.0[0] & o.0[0], self.0[1] & o.0[1], self.0[2] & o.0[2], self.0[3] & o.0[3]])
    }

    pub fn and_not(&self, o: &Self) -> Self {
        Self([self.0[0] & !o.0[0], self.0[1] & !o.0[1], self.0[2] & !o.0[2], self.0[3] & !o.0[3]])
    }

    pub fn is_empty(&self) -> bool {
        self.0 == [0; 4]
    }

    pub fn is_subset_of(&self, o: &Self) -> bool {
        self.and_not(o).is_empty()
    }

    pub fn count(&self) -> u32 {
        self.0.iter().map(|w| w.count_ones()).sum()
    }

    /// Little-endian bytes, the form hashed into position addresses.
    pub fn to_bytes(&self) -> [u8; 32] {
        let mut out = [0u8; 32];
        for (i, w) in self.0.iter().enumerate() {
            out[i * 8..i * 8 + 8].copy_from_slice(&w.to_le_bytes());
        }
        out
    }

    /// States where leg `leg` resolves YES (or NO when `yes` is false).
    pub fn leg(n_legs: usize, leg: usize, yes: bool) -> Self {
        let mut s = Self::EMPTY;
        for w in 0..(1usize << n_legs) {
            if ((w >> leg) & 1 == 1) == yes {
                s.insert(w);
            }
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bit_ops() {
        let a = OutcomeSet::from_states(&[0, 63, 64, 255]);
        assert!(a.contains(255) && a.contains(64) && !a.contains(1));
        assert_eq!(a.count(), 4);
        let b = OutcomeSet::full(256);
        assert!(a.is_subset_of(&b));
        assert_eq!(b.and_not(&a).count(), 252);
    }

    #[test]
    fn leg_sets() {
        let a_yes = OutcomeSet::leg(2, 0, true);
        assert_eq!(a_yes, OutcomeSet::from_states(&[1, 3]));
        let b_no = OutcomeSet::leg(2, 1, false);
        assert_eq!(a_yes.and(&b_no), OutcomeSet::from_states(&[1]));
    }
}
