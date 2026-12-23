;; RNNoise's linear layer with 128-bit SIMD. It replaces one function body in
;; the pinned package, where it takes about 90% of the time. Every row keeps
;; its own lane and adds its columns in the original order, so each result has
;; the same bits as the scalar code. src/tools/denoise-simd.js holds the
;; compiled body and says how to rebuild it.
;;
;; layer: 0 bias, 4 unused, 8 int8 weights, 12 float weights, 16 column index
;; of sparse weights, 20 diagonal, 24 scale, 28 inputs, 32 outputs.
(module
  (memory 1)
  (global $stack (mut i32) (i32.const 0))
  (func (export "linear") (param $layer i32) (param $out i32) (param $in i32)
    (local $rows i32) (local $cols i32) (local $w i32) (local $index i32)
    (local $y i32) (local $end i32) (local $i i32) (local $n i32) (local $q i32)
    (local $p i32) (local $extra i32) (local $row i32) (local $sum f32)
    (local $a v128) (local $b v128) (local $c v128) (local $d v128) (local $x v128)

    (local.set $rows (i32.load offset=32 (local.get $layer)))
    (local.set $cols (i32.load offset=28 (local.get $layer)))
    (local.set $index (i32.load offset=16 (local.get $layer)))
    (local.set $end (i32.add (local.get $out) (i32.shl (local.get $rows) (i32.const 2))))
    (local.set $y (local.get $out))

    (block $weighted
      ;; ---- Float weights. ----
      (if (local.tee $w (i32.load offset=12 (local.get $layer))) (then
        (if (local.get $index) (then
          ;; Sparse blocks of 8 rows by 4 columns.
          (loop $group
            (if (i32.lt_u (local.get $y) (local.get $end)) (then
              (local.set $n (i32.load (local.get $index)))
              (local.set $index (i32.add (local.get $index) (i32.const 4)))
              (local.set $a (v128.const i32x4 0 0 0 0))
              (local.set $b (v128.const i32x4 0 0 0 0))
              (loop $block
                (if (i32.gt_s (local.get $n) (i32.const 0)) (then
                  (local.set $p (i32.add (local.get $in) (i32.shl (i32.load (local.get $index)) (i32.const 2))))
                  (local.set $x (v128.load32_splat (local.get $p)))
                  (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $x) (v128.load align=1 (local.get $w)))))
                  (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $x) (v128.load offset=16 align=1 (local.get $w)))))
                  (local.set $x (v128.load32_splat offset=4 (local.get $p)))
                  (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $x) (v128.load offset=32 align=1 (local.get $w)))))
                  (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $x) (v128.load offset=48 align=1 (local.get $w)))))
                  (local.set $x (v128.load32_splat offset=8 (local.get $p)))
                  (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $x) (v128.load offset=64 align=1 (local.get $w)))))
                  (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $x) (v128.load offset=80 align=1 (local.get $w)))))
                  (local.set $x (v128.load32_splat offset=12 (local.get $p)))
                  (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $x) (v128.load offset=96 align=1 (local.get $w)))))
                  (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $x) (v128.load offset=112 align=1 (local.get $w)))))
                  (local.set $index (i32.add (local.get $index) (i32.const 4)))
                  (local.set $w (i32.add (local.get $w) (i32.const 128)))
                  (local.set $n (i32.sub (local.get $n) (i32.const 1)))
                  (br $block))))
              (v128.store align=1 (local.get $y) (local.get $a))
              (v128.store offset=16 align=1 (local.get $y) (local.get $b))
              (local.set $y (i32.add (local.get $y) (i32.const 32)))
              (br $group))))
          (br $weighted)))

        ;; Dense, stored by column. $extra is the bytes from one column to the next.
        (local.set $extra (i32.shl (local.get $rows) (i32.const 2)))
        (if (i32.eqz (i32.and (local.get $rows) (i32.const 15))) (then
          (loop $group
            (if (i32.lt_u (local.get $y) (local.get $end)) (then
              (local.set $a (v128.const i32x4 0 0 0 0))
              (local.set $b (v128.const i32x4 0 0 0 0))
              (local.set $c (v128.const i32x4 0 0 0 0))
              (local.set $d (v128.const i32x4 0 0 0 0))
              (local.set $p (local.get $w))
              (local.set $i (i32.const 0))
              (loop $column
                (if (i32.lt_s (local.get $i) (local.get $cols)) (then
                  (local.set $x (v128.load32_splat (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2)))))
                  (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $x) (v128.load align=1 (local.get $p)))))
                  (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $x) (v128.load offset=16 align=1 (local.get $p)))))
                  (local.set $c (f32x4.add (local.get $c) (f32x4.mul (local.get $x) (v128.load offset=32 align=1 (local.get $p)))))
                  (local.set $d (f32x4.add (local.get $d) (f32x4.mul (local.get $x) (v128.load offset=48 align=1 (local.get $p)))))
                  (local.set $p (i32.add (local.get $p) (local.get $extra)))
                  (local.set $i (i32.add (local.get $i) (i32.const 1)))
                  (br $column))))
              (v128.store align=1 (local.get $y) (local.get $a))
              (v128.store offset=16 align=1 (local.get $y) (local.get $b))
              (v128.store offset=32 align=1 (local.get $y) (local.get $c))
              (v128.store offset=48 align=1 (local.get $y) (local.get $d))
              (local.set $y (i32.add (local.get $y) (i32.const 64)))
              (local.set $w (i32.add (local.get $w) (i32.const 64)))
              (br $group))))
          (br $weighted)))
        (loop $one
          (if (i32.lt_u (local.get $y) (local.get $end)) (then
            (local.set $sum (f32.const 0))
            (local.set $p (local.get $w))
            (local.set $i (i32.const 0))
            (loop $column
              (if (i32.lt_s (local.get $i) (local.get $cols)) (then
                (local.set $sum (f32.add (local.get $sum) (f32.mul (f32.load (local.get $p))
                  (f32.load (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2)))))))
                (local.set $p (i32.add (local.get $p) (local.get $extra)))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $column))))
            (f32.store (local.get $y) (local.get $sum))
            (local.set $y (i32.add (local.get $y) (i32.const 4)))
            (local.set $w (i32.add (local.get $w) (i32.const 4)))
            (br $one))))
        (br $weighted)))

      ;; ---- 8-bit weights. ----
      (if (local.tee $w (i32.load offset=8 (local.get $layer))) (then
        ;; Inputs become signed bytes, floor(127 x + 0.5), in the 2 KB below the
        ;; stack. This function calls nothing, so the pointer need not move.
        (local.set $q (i32.sub (global.get $stack) (i32.const 2048)))
        (local.set $i (i32.const 0))
        (loop $four
          (if (i32.le_s (i32.add (local.get $i) (i32.const 4)) (local.get $cols)) (then
            (local.set $x (f32x4.mul (v128.const f32x4 127 127 127 127)
              (v128.load align=1 (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2))))))
            (local.set $x (i8x16.shuffle 0 4 16 20 0 0 0 0 0 0 0 0 0 0 0 0
              (i32x4.trunc_sat_f64x2_s_zero (f64x2.floor (f64x2.add (v128.const f64x2 0.5 0.5)
                (f64x2.promote_low_f32x4 (local.get $x)))))
              (i32x4.trunc_sat_f64x2_s_zero (f64x2.floor (f64x2.add (v128.const f64x2 0.5 0.5)
                (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 0 0 0 0 0 0 0 0 (local.get $x) (local.get $x))))))))
            (v128.store32_lane align=1 0 (i32.add (local.get $q) (local.get $i)) (local.get $x))
            (local.set $i (i32.add (local.get $i) (i32.const 4)))
            (br $four))))
        (loop $one
          (if (i32.lt_s (local.get $i) (local.get $cols)) (then
            (i32.store8 (i32.add (local.get $q) (local.get $i))
              (i32.trunc_sat_f64_s (f64.floor (f64.add (f64.const 0.5) (f64.promote_f32 (f32.mul (f32.const 127)
                (f32.load (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2))))))))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $one))))

        ;; Blocks of 8 rows by 4 columns. The scalar code adds one integer per
        ;; row and block to a float. Floats are exact up to 2^24, which 1,024
        ;; inputs of at most 128 * 127 each cannot reach, so the sums stay in
        ;; integers until the end. No layer here is wider with 8-bit weights,
        ;; but trap rather than round differently if one ever is.
        (if (i32.gt_s (local.get $cols) (i32.const 1024)) (then (unreachable)))
        (loop $group
          (if (i32.lt_u (local.get $y) (local.get $end)) (then
            (local.set $a (v128.const i32x4 0 0 0 0))
            (local.set $b (v128.const i32x4 0 0 0 0))
            (local.set $c (v128.const i32x4 0 0 0 0))
            (local.set $d (v128.const i32x4 0 0 0 0))
            (if (local.get $index)
              (then
                (local.set $n (i32.load (local.get $index)))
                (local.set $index (i32.add (local.get $index) (i32.const 4)))
                (loop $block
                  (if (i32.gt_s (local.get $n) (i32.const 0)) (then
                    (local.set $x (i16x8.extend_low_i8x16_s (v128.load32_splat align=1
                      (i32.add (local.get $q) (i32.load (local.get $index))))))
                    (local.set $a (i32x4.add (local.get $a) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s align=1 (local.get $w)))))
                    (local.set $b (i32x4.add (local.get $b) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=8 align=1 (local.get $w)))))
                    (local.set $c (i32x4.add (local.get $c) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=16 align=1 (local.get $w)))))
                    (local.set $d (i32x4.add (local.get $d) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=24 align=1 (local.get $w)))))
                    (local.set $index (i32.add (local.get $index) (i32.const 4)))
                    (local.set $w (i32.add (local.get $w) (i32.const 32)))
                    (local.set $n (i32.sub (local.get $n) (i32.const 1)))
                    (br $block)))))
              (else
                (local.set $p (local.get $q))
                (local.set $n (i32.add (local.get $q) (local.get $cols)))
                (loop $block
                  (if (i32.lt_u (local.get $p) (local.get $n)) (then
                    (local.set $x (i16x8.extend_low_i8x16_s (v128.load32_splat align=1 (local.get $p))))
                    (local.set $a (i32x4.add (local.get $a) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s align=1 (local.get $w)))))
                    (local.set $b (i32x4.add (local.get $b) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=8 align=1 (local.get $w)))))
                    (local.set $c (i32x4.add (local.get $c) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=16 align=1 (local.get $w)))))
                    (local.set $d (i32x4.add (local.get $d) (i32x4.dot_i16x8_s (local.get $x) (v128.load8x8_s offset=24 align=1 (local.get $w)))))
                    (local.set $p (i32.add (local.get $p) (i32.const 4)))
                    (local.set $w (i32.add (local.get $w) (i32.const 32)))
                    (br $block))))))
            ;; Each row's sum is in two neighboring lanes.
            (v128.store align=1 (local.get $y) (f32x4.convert_i32x4_s (i32x4.add
              (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $a) (local.get $b))
              (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $a) (local.get $b)))))
            (v128.store offset=16 align=1 (local.get $y) (f32x4.convert_i32x4_s (i32x4.add
              (i8x16.shuffle 0 1 2 3 8 9 10 11 16 17 18 19 24 25 26 27 (local.get $c) (local.get $d))
              (i8x16.shuffle 4 5 6 7 12 13 14 15 20 21 22 23 28 29 30 31 (local.get $c) (local.get $d)))))
            (local.set $y (i32.add (local.get $y) (i32.const 32)))
            (br $group))))

        (local.set $p (i32.load offset=24 (local.get $layer)))
        (local.set $y (local.get $out))
        (loop $four
          (if (i32.le_u (i32.add (local.get $y) (i32.const 16)) (local.get $end)) (then
            (v128.store align=1 (local.get $y) (f32x4.mul (v128.load align=1 (local.get $p)) (v128.load align=1 (local.get $y))))
            (local.set $p (i32.add (local.get $p) (i32.const 16)))
            (local.set $y (i32.add (local.get $y) (i32.const 16)))
            (br $four))))
        (br $weighted)))

      (memory.fill (local.get $out) (i32.const 0) (i32.shl (local.get $rows) (i32.const 2))))

    ;; ---- Bias. ----
    (if (local.tee $p (i32.load (local.get $layer))) (then
      (local.set $y (local.get $out))
      (loop $four
        (if (i32.le_u (i32.add (local.get $y) (i32.const 16)) (local.get $end)) (then
          (v128.store align=1 (local.get $y) (f32x4.add (v128.load align=1 (local.get $p)) (v128.load align=1 (local.get $y))))
          (local.set $p (i32.add (local.get $p) (i32.const 16)))
          (local.set $y (i32.add (local.get $y) (i32.const 16)))
          (br $four))))
      (loop $one
        (if (i32.lt_u (local.get $y) (local.get $end)) (then
          (f32.store (local.get $y) (f32.add (f32.load (local.get $p)) (f32.load (local.get $y))))
          (local.set $p (i32.add (local.get $p) (i32.const 4)))
          (local.set $y (i32.add (local.get $y) (i32.const 4)))
          (br $one))))))

    ;; ---- Diagonal: three gates, each reading the same inputs. ----
    (if (local.tee $p (i32.load offset=20 (local.get $layer))) (then
      (local.set $y (local.get $out))
      (local.set $n (i32.const 3))
      (loop $gate
        (local.set $i (i32.const 0))
        (loop $four
          (if (i32.le_s (i32.add (local.get $i) (i32.const 4)) (local.get $cols)) (then
            (v128.store align=1 (local.get $y) (f32x4.add (v128.load align=1 (local.get $y))
              (f32x4.mul (v128.load align=1 (local.get $p))
                (v128.load align=1 (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2)))))))
            (local.set $p (i32.add (local.get $p) (i32.const 16)))
            (local.set $y (i32.add (local.get $y) (i32.const 16)))
            (local.set $i (i32.add (local.get $i) (i32.const 4)))
            (br $four))))
        (loop $one
          (if (i32.lt_s (local.get $i) (local.get $cols)) (then
            (f32.store (local.get $y) (f32.add (f32.load (local.get $y)) (f32.mul (f32.load (local.get $p))
              (f32.load (i32.add (local.get $in) (i32.shl (local.get $i) (i32.const 2)))))))
            (local.set $p (i32.add (local.get $p) (i32.const 4)))
            (local.set $y (i32.add (local.get $y) (i32.const 4)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $one))))
        (br_if $gate (local.tee $n (i32.sub (local.get $n) (i32.const 1)))))))))
