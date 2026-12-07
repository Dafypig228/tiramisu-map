/**
 * map-data.js — NUET_cinnabon Mind Map tree.
 * Every node can have:
 *   - file: exact filename to match from Linked Folder / OPFS
 *   - files: [{ label: 'Paper' | 'Answers' | 'Solution' | ..., file }] for grouped Mocks & Leaks
 *   - url: external link (YouTube, Notion, Drive, Telegram)
 *   - size: human-readable size warning
 *   - note: short description
 */
export const MAP_TREE = {
  id: 'root',
  title: 'NUET Prep World',
  kind: 'root',
  children: [
    {
      id: 'general',
      title: '1. Start & Guides',
      kind: 'branch',
      children: [
        { id: 'nuet-spec', title: 'NUET 2026 Math Spec', file: 'NUET 2026 Math Specification.pdf', size: '264 KB' },
        { id: 'study-moon', title: 'study w moon (YouTube)', url: 'https://youtube.com/playlist?list=PLpSu1_JVGIUhVbyKBl-j0l5RsmkdFYJWw', note: 'Video explanations by question type' },
        { id: 'justprepy-drive', title: 'justprepy Google Drive', url: 'https://drive.google.com/drive/folders/1mRCAoFxdr1BGGssUbbBS-agCSOHBOypL?usp=sharing', note: 'CT & Math folders' },
        { id: 'okulyk', title: 'Okulyk.kz (School books)', url: 'https://okulyk.kz/' },
        { id: 'mektep', title: 'Mektep Online Math', url: 'https://youtube.com/@mektep_online_matematika' },
      ],
    },
    {
      id: 'math',
      title: '2. Mathematics',
      kind: 'branch',
      children: [
        {
          id: 'math-base',
          title: 'Step 1 · Base & Modules',
          kind: 'sub',
          children: [
            { id: 'm-theory', title: 'Testing Theory', file: 'Testing_theory.pdf', size: '873 KB' },
            { id: 'm1', title: 'M1 Units', file: 'M1 Units.pdf', size: '387 KB' },
            { id: 'm2', title: 'M2 Number', file: 'M2 Number.pdf', size: '591 KB' },
            { id: 'm3', title: 'M3 Ratio & Proportion', file: 'M3 Ratio and Proportion.pdf', size: '2.3 MB' },
            { id: 'm4', title: 'M4 Algebra', file: 'M4 Algebra.pdf', size: '683 KB' },
            { id: 'm5', title: 'M5 Geometry', file: 'M5 Geometry.pdf', size: '948 KB' },
            { id: 'g7-geo', title: '7 Geometry', file: '7_GEOMETRY.pdf', size: '2.5 MB' },
            { id: 'g8-alg', title: '8 Algebra', file: '8_ALGEBRA.pdf', size: '2.9 MB' },
            { id: 'g8-geo', title: '8 Geometry', file: '8_GEOMETRY.pdf', size: '4.4 MB' },
            { id: 'g9-alg', title: '9 Algebra', file: '9_ALGEBRA.pdf', size: '4.6 MB' },
            { id: 'g9-geo', title: '9 Geometry', file: '9_GEOMETRY.pdf', size: '4.4 MB' },
            { id: 'g10-alg', title: '10 Algebra', file: '10_ALGEBRA.pdf', size: '12.5 MB' },
            { id: 'g10-geo', title: '10 Geometry', file: '10_GEOMETRY.pdf', size: '4.2 MB' },
            { id: 'g10-app', title: '10 Applied Maths', file: '10_APPLIED_MATHS.pdf', size: '17.7 MB' },
            { id: 'g11-eq', title: 'Grade 11 Equations', file: 'Equations for grade 11.pdf', size: '623 KB' },
          ],
        },
        {
          id: 'math-theory',
          title: 'Step 2 · Theory & Zambak',
          kind: 'sub',
          children: [
            {
              id: 'mukh-geom',
              title: 'NUET Geometry Theory (EN/RU/Sheet)',
              files: [
                { label: 'EN Theory', file: 'NUET_Geometry_Theory_EN_from(mukh_nonchalant).pdf' },
                { label: 'RU Theory', file: 'NUET_Geometry_Theory_RU_from(mukh_nonchalant).pdf' },
                { label: 'Formula Sheet', file: 'NUET_Geometry_Formula_Sheet_RU:EN_from(mukh_nonchalant).pdf' },
              ],
            },
            {
              id: 'mukh-pbook',
              title: 'M5 Problem Books (Theory + Stereo)',
              files: [
                { label: 'Theory (210)', file: 'NUET_M5_Problem_Book_Theory_from(mukh_nonchalant).pdf' },
                { label: 'Stereometry (113)', file: 'NUET_M5_Stereometry_Problem_Book_from(mukh_nonchalant).pdf' },
              ],
            },
            { id: 'z-poly', title: 'Zambak · Polygons', file: 'POLYGONS.pdf', size: '14.9 MB' },
            { id: 'z-ang', title: 'Zambak · Angles & Triangles', file: 'Angles_and_Triangles.pdf', size: '28.3 MB' },
            { id: 'z-solid', title: 'Zambak · Solid Geometry', file: 'SOLID_GEOMETRY.pdf', size: '12.7 MB' },
            { id: 'z-vec', title: 'Zambak · Vectors in Plane', file: 'VECTORS_IN_THE_PLANE.pdf', size: '1.8 MB' },
            {
              id: 'z-lines',
              title: 'Zambak · Lines & Circles',
              files: [
                { label: 'Book 1', file: 'Analytic_Analysis_of_LINES_and_CIRCLES.pdf' },
                { label: 'Taskiran', file: 'Analytic_Analysis_of_Lines_and_Circles_Zambak_by_Muhammer_Taşkıran.pdf' },
              ],
            },
            { id: 'z-polyn', title: 'Zambak · Polynomials 1', file: 'POLYNOMIALS_1.pdf', size: '8.1 MB' },
            { id: 'z-func', title: 'Zambak · Functions', file: 'FUNCTIONS.pdf', size: '15.5 MB' },
            { id: 'z-quad', title: 'Zambak · Quadratics', file: 'QUADRATICS.pdf', size: '17.6 MB' },
            { id: 'z-trig', title: 'Zambak · Intro to Trig', file: 'INTRO_TO_TRIGONOMETRY.pdf', size: '13.5 MB' },
            {
              id: 'z-seq',
              title: 'Zambak · Sequences',
              files: [
                { label: 'Sequence', file: 'SEQUENCE.pdf' },
                { label: 'Arith & Geom', file: 'ARITHMETIC_AND_GEOMETRIK_SEQUENCES.pdf' },
              ],
            },
            {
              id: 'z-full',
              title: 'Zambak Full + Explanations',
              files: [
                { label: 'Zambak', file: 'Zambak (1).pdf' },
                { label: 'With Explanations', file: 'Zambak_with explanations.pdf' },
              ],
            },
            { id: 'mathbook2', title: 'MathBook 2.0', file: 'MathBook 2.0.pdf', size: '2.9 MB' },
            { id: 'math-nuet', title: 'Math_nuet.pdf', file: 'Math_nuet.pdf', size: '6.2 MB' },
          ],
        },
        {
          id: 'math-practice',
          title: 'Step 3 · Topic Practice',
          kind: 'sub',
          children: [
            { id: 'vitaly', title: 'Сборник Виталия (Notion)', url: 'https://decorous-giant-147.notion.site/NUET-Math-14178777b7b980bb932ceef73dc354e0', note: 'Sorted algebra leaks' },
            { id: 'p-frac', title: 'Algebraic Fractions', file: 'algebraic_fractions_exam_questions.pdf', size: '3.8 MB' },
            { id: 'p-eq1', title: 'Equations Exam Qs', file: 'equations_exam_questions_i.pdf', size: '8.6 MB' },
            { id: 'p-eq2', title: 'Equations Advanced', file: 'equations_advanced_skills.pdf', size: '15.3 MB' },
            { id: 'p-ineq', title: 'Inequalities', file: 'inequalities_exam_questions.pdf', size: '3.5 MB' },
            { id: 'p-quad', title: 'Quadratics', file: 'quadratics_exam_questions.pdf', size: '11.1 MB' },
            { id: 'p-disc', title: 'Discriminant', file: 'discriminant_exam_questions.pdf', size: '7.0 MB' },
            { id: 'p-cub', title: 'Cubics', file: 'cubics_exam_questions.pdf', size: '4.3 MB' },
            {
              id: 'p-poly',
              title: 'Polynomials (4 packs)',
              files: [
                { label: 'Intro Qs', file: 'polynomials_exam_questions_intro.pdf' },
                { label: 'Practice Intro', file: 'polynomials_practice_intro.pdf' },
                { label: 'Polynomials', file: 'polynomials.pdf' },
                { label: 'Roots', file: 'roots_of_polynomial_equations.pdf' },
              ],
            },
            { id: 'p-bin', title: 'Binomial Expansions', file: 'binomial_expansions_exam_questions.pdf', size: '9.2 MB' },
            { id: 'p-curv', title: 'Curve Sketching', file: 'curve_sketching_exam_questions.pdf', size: '1.7 MB' },
            { id: 'p-word', title: 'Word Problems', file: 'Word Problems.pdf', size: '4.9 MB' },
            {
              id: 'p-geo',
              title: 'Geometry Practice Packs',
              files: [
                { label: 'Problem Book', file: 'GEOMETRY PROBLEM BOOK.pdf' },
                { label: 'Geo P4', file: '8.Geometry-QP-P4.pdf' },
                { label: 'Geo Test #2', file: 'Geometry Test #2.pdf' },
              ],
            },
            {
              id: 'p-prep',
              title: 'PrepPros & 5 lb.',
              files: [
                { label: 'PrepPros 150', file: 'PrepPros 150 Math Questions #1.pdf' },
                { label: 'PrepPros 2.0', file: 'PrepPros2_Premium 2nd version.pdf' },
                { label: '5 lb.', file: '5_lb.pdf' },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'ct',
      title: '3. Critical Thinking',
      kind: 'branch',
      children: [
        { id: 'ct-info', title: 'TSA / BMAT / Green Book', url: 'https://drive.google.com/drive/folders/1mRCAoFxdr1BGGssUbbBS-agCSOHBOypL?usp=sharing', note: 'Drop TSA / BMAT PDFs onto the map to solve them here' },
        { id: 'ct-org', title: 'Organic Chemistry Tutor (Math)', url: 'https://www.youtube.com/@TheOrganicChemistryTutor' },
      ],
    },
    {
      id: 'physics',
      title: '4. Physics',
      kind: 'branch',
      children: [
        { id: 'ph-def', title: 'Physics Definitions', file: 'Physics Definitions.pdf', size: '148 KB' },
        { id: 'ph-first', title: 'First Step in Physics (Semih)', file: 'Physics_Series_Semih_Ayd_305_n_Osman_Karaayvaz_First_Step_in_Physics.pdf', size: '31.4 MB' },
        { id: 'ph-b11', title: 'Bizhanov Grade 11', file: 'Physics Grade 11 Bizhanov.pdf', size: '3.3 MB' },
        { id: 'ph-b12', title: 'Bizhanov Grade 12', file: 'Physics Grade 12 Bizhanov.pdf', size: '3.8 MB' },
        { id: 'ph-a2', title: 'Physics Notes A2', file: 'Physics Notes A2.pdf', size: '7.6 MB' },
        { id: 'ph-cie', title: 'CIE A-Level Notes', file: 'Physics CIE A level Notes.pdf', size: '130.7 MB' },
        { id: 'ph-cb', title: 'Physics Coursebook Exam', file: 'Physics Coursebook Exam.pdf', size: '291.9 MB' },
      ],
    },
    {
      id: 'mocks',
      title: '5. Mocks & Leaks',
      kind: 'branch',
      children: [
        {
          id: 'leaks-2026',
          title: '2026 Math Leaks (Waves 1–4)',
          kind: 'sub',
          children: [
            { id: 'w1', title: '2026 Wave 1', files: [{ label: 'Mock', file: '2026_NUET_Math_Wave1_Leaks.pdf' }, { label: 'Answers', file: '2026_NUET_Math_Wave1_Answers.pdf' }, { label: 'Raw 1+2', file: 'сливы 1 и 2 поток(2026 math).pdf' }] },
            { id: 'w2', title: '2026 Wave 2', files: [{ label: 'Mock', file: '2026_NUET_Math_Wave2_Leaks.pdf' }, { label: 'Answers', file: '2026_NUET_Math_Wave2_Answers.pdf' }] },
            { id: 'w3', title: '2026 Wave 3', files: [{ label: 'Mock', file: '2026_NUET_Math_Wave3_Leaks.pdf' }, { label: 'Answers', file: '2026_NUET_Math_Wave3_Answers.pdf' }, { label: 'Raw 3', file: 'сливы 3 поток(2026 math).pdf' }] },
            { id: 'w4', title: '2026 Wave 4', files: [{ label: 'Mock', file: '2026_NUET_Math_Wave4_Leaks.pdf' }, { label: 'Answers', file: '2026_NUET_Math_Wave4_Answers.pdf' }, { label: 'Raw 4', file: 'сливы 4 поток(2026 math).pdf' }] },
          ],
        },
        {
          id: 'past-papers',
          title: 'Past Papers & 2025 Leaks',
          kind: 'sub',
          children: [
            { id: 'leak-25', title: '2025 Leaks (2nd wave)', file: 'СБОРНИК СЛИВ НУЕТ 2025 2ой поток.pdf', size: '448 KB' },
            { id: 'nuf-21', title: 'NUFYPET 2021', file: 'NUFYPET 2021.pdf', size: '523 KB' },
            { id: 'prac-t', title: 'NUET Prac Test', file: 'NUET PRAC TEST.pdf', size: '4.4 MB' },
          ],
        },
        {
          id: 'mock-1-7',
          title: 'Mock Exams #1 – #7',
          kind: 'sub',
          children: [
            { id: 'mk1', title: 'Mock Exam #1', files: [{ label: 'Paper', file: 'Mock Exam #1 (1).pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #1.pdf' }, { label: 'Solution', file: 'Solution for Mock Exam 1.pdf' }] },
            { id: 'mk2', title: 'Mock Exam #2', files: [{ label: 'Paper', file: 'Mock Exam #2.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #2.pdf' }, { label: 'Solution', file: 'Solution to Mock Exam #2.pdf' }] },
            { id: 'mk3', title: 'Mock Exam #3', files: [{ label: 'Paper', file: 'Mock Exam #3.pdf' }, { label: 'Answers', file: 'Answers to Mock Exam #3.pdf' }, { label: 'Solution', file: 'Solution to Mock Exam #3.pdf' }] },
            { id: 'mk4', title: 'Mock Exam #4', files: [{ label: 'Paper', file: 'Mock Exam #4.pdf' }, { label: 'Answers', file: 'Answers to Mock Exam #4.pdf' }] },
            { id: 'mk5', title: 'Mock Exam #5', files: [{ label: 'Paper', file: 'Mock Exam #5.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #5.pdf' }, { label: 'Solution', file: 'Solution to Mock Exam #5.pdf' }] },
            { id: 'mk6', title: 'Mock Exam #6', files: [{ label: 'Paper', file: 'Mock Exam #6.pdf' }, { label: 'Sol 1-18', file: 'Solution to 1-18.pdf' }] },
            { id: 'mk7', title: 'Mock Exam #7', files: [{ label: 'Paper', file: 'Mock Exam #7.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #7.pdf' }, { label: 'Solution', file: 'Solution to Mock Exam #7.pdf' }] },
          ],
        },
        {
          id: 'mock-8-14',
          title: 'Mock Exams #8 – #14',
          kind: 'sub',
          children: [
            { id: 'mk8', title: 'Mock Exam #8', files: [{ label: 'Paper', file: 'Mock Exam #8.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #8.pdf' }, { label: 'Solution', file: 'Solution to Mock Exam #8.pdf' }] },
            { id: 'mk9', title: 'Mock Exam #9', files: [{ label: 'Paper', file: 'Mock Exam #9.pdf' }, { label: 'Answers', file: 'Answer Mock Exam #9.pdf' }] },
            { id: 'mk10', title: 'Mock Exam #10', files: [{ label: 'Paper', file: 'Mock Exam #10.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #10.pdf' }] },
            { id: 'mk11', title: 'Mock Exam #11', files: [{ label: 'Paper', file: 'Mock Exam #11.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #11.pdf' }] },
            { id: 'mk12', title: 'Mock Exam #12', files: [{ label: 'Paper', file: 'Mock Exam #12.pdf' }, { label: 'Answers', file: 'Answer to Mock Exam #12.pdf' }] },
            { id: 'mk13', title: 'Mock Exam #13', files: [{ label: 'Paper', file: 'Mock Exam #13.pdf' }], note: 'Answers in .docx in TG' },
            { id: 'mk14', title: 'Mock Exam #14', files: [{ label: 'Paper', file: 'Mock Exam #14.pdf' }], note: 'Answers in .docx in TG' },
          ],
        },
      ],
    },
  ],
};