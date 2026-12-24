//! Deterministic plan and advice templates.
//!
//! These functions build valid, bounded JSON directly from the user's
//! profile. The planner tries the self-hosted inference service first and
//! falls back to these templates whenever inference is unavailable, times
//! out, or returns unusable output, so plan generation stays fast and
//! always works.

use serde_json::{json, Value};
use std::collections::HashMap;

pub(crate) const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

struct MealOption {
    name: &'static str,
    items: &'static str,
    kcal: u32,
    protein: u32,
    cost: u32,
}

const BREAKFASTS: [MealOption; 7] = [
    MealOption {
        name: "Vegetable poha with milk",
        items: "1.5 cup vegetable poha + 1 glass toned milk",
        kcal: 300,
        protein: 11,
        cost: 22,
    },
    MealOption {
        name: "Moong dal cheela with curd",
        items: "2 moong dal cheela + mint chutney + 1 cup curd",
        kcal: 320,
        protein: 17,
        cost: 24,
    },
    MealOption {
        name: "Masala oats with milk",
        items: "1 bowl vegetable masala oats + 1 glass milk",
        kcal: 300,
        protein: 13,
        cost: 22,
    },
    MealOption {
        name: "Idli with sambar",
        items: "3 idli + 1 bowl sambar + coconut chutney",
        kcal: 320,
        protein: 11,
        cost: 18,
    },
    MealOption {
        name: "Paneer paratha with curd",
        items: "1 whole-wheat paneer paratha + 1 cup curd",
        kcal: 360,
        protein: 17,
        cost: 30,
    },
    MealOption {
        name: "Besan chilla with buttermilk",
        items: "2 besan chilla + mint chutney + 1 glass buttermilk",
        kcal: 310,
        protein: 14,
        cost: 22,
    },
    MealOption {
        name: "Upma with sprouts",
        items: "1 bowl vegetable upma + 1/2 bowl moong sprouts",
        kcal: 300,
        protein: 12,
        cost: 20,
    },
];

const LUNCHES: [MealOption; 7] = [
    MealOption {
        name: "Dal roti bowl",
        items: "3 roti + 1 katori toor dal + mixed veg sabzi + salad",
        kcal: 450,
        protein: 18,
        cost: 25,
    },
    MealOption {
        name: "Rajma rice bowl",
        items: "1 cup rice + 1 katori rajma + cucumber salad",
        kcal: 470,
        protein: 17,
        cost: 24,
    },
    MealOption {
        name: "Chole roti plate",
        items: "3 roti + 1 katori chole + onion salad",
        kcal: 450,
        protein: 18,
        cost: 24,
    },
    MealOption {
        name: "Paneer bhurji roti",
        items: "3 roti + paneer bhurji + salad",
        kcal: 500,
        protein: 22,
        cost: 30,
    },
    MealOption {
        name: "Soya curry rice",
        items: "1 cup rice + soya chunk curry + salad",
        kcal: 470,
        protein: 23,
        cost: 28,
    },
    MealOption {
        name: "Sambar rice with curd",
        items: "1.5 cup sambar rice + 1 bowl curd + salad",
        kcal: 450,
        protein: 16,
        cost: 22,
    },
    MealOption {
        name: "Moong dal khichdi",
        items: "1.5 cup moong dal khichdi + 1 bowl curd + salad",
        kcal: 430,
        protein: 16,
        cost: 22,
    },
];

const SNACKS: [MealOption; 7] = [
    MealOption {
        name: "Apple and peanuts",
        items: "1 apple + 10 peanuts",
        kcal: 180,
        protein: 6,
        cost: 10,
    },
    MealOption {
        name: "Roasted chana",
        items: "1/2 cup roasted chana",
        kcal: 150,
        protein: 8,
        cost: 12,
    },
    MealOption {
        name: "Buttermilk and sprouts",
        items: "1 glass buttermilk + 1/2 bowl moong sprouts",
        kcal: 130,
        protein: 8,
        cost: 8,
    },
    MealOption {
        name: "Banana and curd",
        items: "1 banana + 1/2 cup curd",
        kcal: 190,
        protein: 7,
        cost: 10,
    },
    MealOption {
        name: "Roasted makhana",
        items: "1 bowl roasted makhana",
        kcal: 120,
        protein: 4,
        cost: 12,
    },
    MealOption {
        name: "Veg sticks with peanut chutney",
        items: "Carrot and cucumber sticks + 1 tbsp peanut chutney",
        kcal: 130,
        protein: 5,
        cost: 10,
    },
    MealOption {
        name: "Boiled corn",
        items: "1 cup boiled sweet corn + lemon",
        kcal: 140,
        protein: 5,
        cost: 10,
    },
];

const DINNERS: [MealOption; 7] = [
    MealOption {
        name: "Roti with moong dal",
        items: "2 roti + 1 katori moong dal + mixed veg sabzi",
        kcal: 420,
        protein: 17,
        cost: 24,
    },
    MealOption {
        name: "Vegetable khichdi with curd",
        items: "1.5 cup vegetable khichdi + 1 bowl curd",
        kcal: 400,
        protein: 15,
        cost: 26,
    },
    MealOption {
        name: "Soya bhurji roti",
        items: "2 roti + soya chunk bhurji + salad",
        kcal: 420,
        protein: 20,
        cost: 22,
    },
    MealOption {
        name: "Dal rice with vegetables",
        items: "1 cup rice + 1 katori dal + mixed veg sabzi",
        kcal: 430,
        protein: 16,
        cost: 28,
    },
    MealOption {
        name: "Paneer bhurji roti",
        items: "2 roti + paneer bhurji + salad",
        kcal: 450,
        protein: 21,
        cost: 24,
    },
    MealOption {
        name: "Dal soup with roti",
        items: "2 roti + 1 bowl vegetable dal soup + salad",
        kcal: 380,
        protein: 15,
        cost: 20,
    },
    MealOption {
        name: "Palak paneer roti",
        items: "2 roti + palak paneer + cucumber salad",
        kcal: 440,
        protein: 20,
        cost: 22,
    },
];

/// Extra protein for non-vegetarian lunches: (name, kcal, protein, cost).
const NONVEG_LUNCH: [(&str, u32, u32, u32); 7] = [
    ("75 g chicken curry", 180, 24, 28),
    ("75 g fish curry", 150, 20, 26),
    ("75 g chicken curry", 180, 24, 28),
    ("75 g chicken curry", 180, 24, 28),
    ("75 g fish curry", 150, 20, 26),
    ("75 g chicken curry", 180, 24, 28),
    ("75 g fish curry", 150, 20, 26),
];

/// (name, kcal, protein, cost)
const EGG_ADDON: (&str, u32, u32, u32) = ("2 boiled eggs", 140, 12, 10);

#[derive(Clone, Copy, PartialEq, Eq)]
enum DietKind {
    Veg,
    Egg,
    NonVeg,
}

fn diet_kind(diet: &str) -> DietKind {
    match diet.trim().to_ascii_lowercase().as_str() {
        "nonveg" | "non-veg" | "non_veg" => DietKind::NonVeg,
        "egg" | "eggetarian" => DietKind::Egg,
        _ => DietKind::Veg,
    }
}

/// FitMentor's shared `MealPlan.diet` only allows `"veg" | "nonveg"`; egg
/// diets are therefore exposed as `nonveg` while keeping eggs and no meat.
pub fn meal_plan_diet(diet: &str) -> &'static str {
    match diet_kind(diet) {
        DietKind::Veg => "veg",
        DietKind::Egg | DietKind::NonVeg => "nonveg",
    }
}

fn clean_health(health: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in health {
        let lower = item.trim().to_ascii_lowercase();
        if lower.is_empty() || lower == "none" || out.contains(&lower) {
            continue;
        }
        out.push(lower);
    }
    out
}

fn health_note(health: &[String]) -> String {
    let mut notes: Vec<&str> = Vec::new();
    for condition in clean_health(health) {
        let note = match condition.as_str() {
            "diabetes" => "no added sugar",
            "bp" | "hypertension" => "low salt",
            "heart_disease" | "heart" => "low oil and salt",
            "thyroid" => "cooked veggies, iodized salt",
            "asthma" => "fresh fruit and vegetables",
            "joint" | "arthritis" => "omega-3 rich foods",
            "other" => "doctor-approved portions",
            _ => "balanced portions",
        };
        if !notes.contains(&note) {
            notes.push(note);
        }
    }
    notes.join("; ")
}

pub(crate) fn health_caution(health: &[String]) -> Option<String> {
    let conditions = clean_health(health);
    if conditions.is_empty() {
        return None;
    }
    if conditions.iter().any(|item| {
        matches!(
            item.as_str(),
            "heart_disease" | "heart" | "bp" | "hypertension"
        )
    }) {
        return Some(
            "Keep effort moderate, breathe steadily and get medical clearance first.".into(),
        );
    }
    if conditions.iter().any(|item| item == "asthma") {
        return Some(
            "Warm up slowly, keep your inhaler nearby and stop if breathing worsens.".into(),
        );
    }
    if conditions
        .iter()
        .any(|item| matches!(item.as_str(), "joint" | "arthritis"))
    {
        return Some("Use a pain-free range and avoid deep joint loading.".into());
    }
    if conditions.iter().any(|item| item == "diabetes") {
        return Some("Carry a fast-acting snack if you take glucose-lowering medicine.".into());
    }
    if conditions.iter().any(|item| item == "thyroid") {
        return Some("Keep rest periods consistent and ask your doctor about fatigue.".into());
    }
    Some("Check with a doctor before starting this routine.".into())
}

fn scaled_amount(amount: u32, scale: f64) -> u32 {
    ((amount as f64 * scale).round() as u32).max(1)
}

fn day_meals(day: usize, diet: DietKind, health: &[String], budget: i64) -> Vec<Value> {
    let breakfast = &BREAKFASTS[day % BREAKFASTS.len()];
    let lunch = &LUNCHES[day % LUNCHES.len()];
    let snack = &SNACKS[day % SNACKS.len()];
    let dinner = &DINNERS[day % DINNERS.len()];
    let options = [breakfast, lunch, snack, dinner];

    let mut extras: Vec<Vec<(&str, u32, u32)>> = vec![Vec::new(); 4];
    let mut reference_cost = options.iter().map(|option| option.cost).sum::<u32>();
    if matches!(diet, DietKind::Egg | DietKind::NonVeg) {
        let (name, kcal, protein, cost) = EGG_ADDON;
        extras[0].push((name, kcal, protein));
        reference_cost += cost;
    }
    if diet == DietKind::NonVeg {
        let (name, kcal, protein, cost) = NONVEG_LUNCH[day % NONVEG_LUNCH.len()];
        extras[1].push((name, kcal, protein));
        reference_cost += cost;
    }

    // Scale portions toward the user's daily budget while keeping every meal
    // realistic and affordable.
    let target_budget = (budget as f64).clamp(80.0, 400.0);
    let scale = (target_budget / reference_cost.max(1) as f64).clamp(0.55, 1.35);
    let health_suffix = health_note(health);
    let labels = ["Breakfast", "Lunch", "Snack", "Dinner"];
    let mut out = Vec::with_capacity(4);

    for (slot, option) in options.into_iter().enumerate() {
        let mut items = option.items.to_string();
        for (name, _, _) in &extras[slot] {
            items.push_str(" + ");
            items.push_str(name);
        }
        if slot == 3 && !health_suffix.is_empty() {
            items.push_str(" (");
            items.push_str(&health_suffix);
            items.push(')');
        }
        let meal_kcal = option.kcal + extras[slot].iter().map(|(_, kcal, _)| *kcal).sum::<u32>();
        let meal_protein = option.protein
            + extras[slot]
                .iter()
                .map(|(_, _, protein)| *protein)
                .sum::<u32>();
        out.push(json!({
            "name": format!("{}: {}", labels[slot], option.name),
            "items": items,
            "kcal": scaled_amount(meal_kcal, scale),
            "protein": scaled_amount(meal_protein, scale),
        }));
    }

    out
}

/// Build a complete 7-day meal plan with wrapper fields expected by the UI.
pub fn meal_week(date: &str, diet: &str, budget: i64, health: &[String]) -> Value {
    let kind = diet_kind(diet);
    let wrapped_diet = meal_plan_diet(diet);
    Value::Array(
        (0..7)
            .map(|index| {
                json!({
                    "id": format!("plan-{date}-{index}"),
                    "title": WEEKDAYS[index],
                    "weekday": index,
                    "budgetPerDay": budget,
                    "diet": wrapped_diet,
                    "meals": day_meals(index, kind, health, budget),
                })
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------
// Workout plan template
// ---------------------------------------------------------------------------

struct ExerciseDef {
    name: &'static str,
    alt: &'static str,
    muscles: &'static [&'static str],
    tip: &'static str,
}

fn exercise(
    name: &'static str,
    alt: &'static str,
    muscles: &'static [&'static str],
    tip: &'static str,
) -> ExerciseDef {
    ExerciseDef {
        name,
        alt,
        muscles,
        tip,
    }
}

fn exercise_pool(pattern: &str, place: &str) -> Vec<ExerciseDef> {
    let home = place.eq_ignore_ascii_case("home");
    match (pattern, home) {
        ("push", false) => vec![
            exercise(
                "Barbell Bench Press",
                "Dumbbell Bench Press",
                &["Chest", "Triceps"],
                "Lower to mid-chest with shoulder blades set.",
            ),
            exercise(
                "Seated Dumbbell Shoulder Press",
                "Machine Shoulder Press",
                &["Shoulders"],
                "Press overhead without arching your lower back.",
            ),
            exercise(
                "Incline Dumbbell Press",
                "Incline Machine Press",
                &["Upper Chest"],
                "Use a 30-degree bench and control the lowering.",
            ),
            exercise(
                "Dumbbell Lateral Raise",
                "Cable Lateral Raise",
                &["Side Delts"],
                "Lead with elbows and stop at shoulder height.",
            ),
            exercise(
                "Rope Triceps Pushdown",
                "Overhead Cable Extension",
                &["Triceps"],
                "Keep elbows pinned to your sides.",
            ),
        ],
        ("push", true) => vec![
            exercise(
                "Push-up",
                "Incline Push-up",
                &["Chest", "Triceps"],
                "Keep a straight line from head to heels.",
            ),
            exercise(
                "Pike Push-up",
                "Chair Shoulder Press",
                &["Shoulders"],
                "Lower the head between your hands under control.",
            ),
            exercise(
                "Incline Push-up",
                "Knee Push-up",
                &["Upper Chest"],
                "Use a sturdy chair or table and move slowly.",
            ),
            exercise(
                "Diamond Push-up",
                "Wide Push-up",
                &["Triceps"],
                "Keep elbows close to your ribs.",
            ),
            exercise(
                "Chair Dips",
                "Bench Dips",
                &["Triceps"],
                "Lean only slightly and avoid shrugging.",
            ),
        ],
        ("pull", false) => vec![
            exercise(
                "Lat Pulldown",
                "Assisted Pull-up",
                &["Lats", "Upper Back"],
                "Pull elbows down toward your ribs, not behind your neck.",
            ),
            exercise(
                "Seated Cable Row",
                "Chest-Supported Row",
                &["Mid Back"],
                "Squeeze shoulder blades without leaning back.",
            ),
            exercise(
                "Face Pull",
                "Reverse Pec Deck",
                &["Rear Delts", "Upper Back"],
                "Pull the rope toward your forehead with high elbows.",
            ),
            exercise(
                "Dumbbell Biceps Curl",
                "Cable Curl",
                &["Biceps"],
                "Keep elbows still and avoid swinging the weight.",
            ),
            exercise(
                "Dead Bug",
                "Plank",
                &["Core"],
                "Brace your ribs down and move slowly.",
            ),
        ],
        ("pull", true) => vec![
            exercise(
                "Doorframe Towel Row",
                "Resistance Band Row",
                &["Lats", "Upper Back"],
                "Pull your chest toward the frame without leaning.",
            ),
            exercise(
                "Table Inverted Row",
                "Resistance Band Row",
                &["Mid Back"],
                "Keep your body straight and pull with your back.",
            ),
            exercise(
                "Reverse Snow Angel",
                "Band Pull-apart",
                &["Rear Delts", "Upper Back"],
                "Move slowly and keep your neck relaxed.",
            ),
            exercise(
                "Towel Biceps Curl",
                "Band Curl",
                &["Biceps"],
                "Keep elbows tucked and resist the lowering.",
            ),
            exercise(
                "Dead Bug",
                "Plank",
                &["Core"],
                "Brace your ribs down and move slowly.",
            ),
        ],
        ("legs", false) => vec![
            exercise(
                "Goblet Squat",
                "Box Squat",
                &["Quads", "Glutes"],
                "Sit down between your hips with knees tracking over toes.",
            ),
            exercise(
                "Romanian Deadlift",
                "Dumbbell Romanian Deadlift",
                &["Hamstrings", "Glutes"],
                "Push hips back and keep the weight close to your legs.",
            ),
            exercise(
                "Leg Press",
                "Hack Squat",
                &["Quads", "Glutes"],
                "Keep your lower back flat against the pad.",
            ),
            exercise(
                "Walking Lunge",
                "Reverse Lunge",
                &["Quads", "Glutes"],
                "Take a controlled step and keep your torso upright.",
            ),
            exercise(
                "Standing Calf Raise",
                "Seated Calf Raise",
                &["Calves"],
                "Pause briefly at the top and lower slowly.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Brace your abs and keep a straight line.",
            ),
        ],
        ("legs", true) => vec![
            exercise(
                "Bodyweight Squat",
                "Chair Squat",
                &["Quads", "Glutes"],
                "Sit back with knees tracking over toes.",
            ),
            exercise(
                "Split Squat",
                "Step-up",
                &["Quads", "Glutes"],
                "Keep your front foot flat and torso tall.",
            ),
            exercise(
                "Glute Bridge",
                "Single-leg Glute Bridge",
                &["Glutes", "Hamstrings"],
                "Drive through your heels and squeeze at the top.",
            ),
            exercise(
                "Reverse Lunge",
                "Step-back Lunge",
                &["Quads", "Glutes"],
                "Step back softly and keep your balance.",
            ),
            exercise(
                "Standing Calf Raise",
                "Single-leg Calf Raise",
                &["Calves"],
                "Pause at the top and lower slowly.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Brace your abs and keep a straight line.",
            ),
        ],
        ("upper", false) => vec![
            exercise(
                "Barbell Bench Press",
                "Dumbbell Bench Press",
                &["Chest", "Triceps"],
                "Use a spotter or safety bars for heavier sets.",
            ),
            exercise(
                "One-Arm Dumbbell Row",
                "Seated Cable Row",
                &["Back", "Biceps"],
                "Pull the weight toward your hip, not your shoulder.",
            ),
            exercise(
                "Seated Dumbbell Shoulder Press",
                "Machine Shoulder Press",
                &["Shoulders"],
                "Press smoothly without arching your back.",
            ),
            exercise(
                "Lat Pulldown",
                "Assisted Pull-up",
                &["Lats", "Upper Back"],
                "Keep your chest tall and pull with your elbows.",
            ),
            exercise(
                "Dumbbell Biceps Curl",
                "Cable Curl",
                &["Biceps"],
                "Keep elbows still and avoid swinging.",
            ),
            exercise(
                "Rope Triceps Pushdown",
                "Bench Dips",
                &["Triceps"],
                "Lock elbows to your sides and control the return.",
            ),
        ],
        ("upper", true) => vec![
            exercise(
                "Push-up",
                "Incline Push-up",
                &["Chest", "Triceps"],
                "Keep your body straight and lower under control.",
            ),
            exercise(
                "Doorframe Towel Row",
                "Table Inverted Row",
                &["Back", "Biceps"],
                "Pull your chest toward the frame with elbows down.",
            ),
            exercise(
                "Pike Push-up",
                "Chair Shoulder Press",
                &["Shoulders"],
                "Lower your head between your hands slowly.",
            ),
            exercise(
                "Chair Dips",
                "Bench Dips",
                &["Triceps"],
                "Keep shoulders down and avoid bouncing.",
            ),
            exercise(
                "Towel Biceps Curl",
                "Band Curl",
                &["Biceps"],
                "Resist the lowering phase.",
            ),
            exercise(
                "Band Pull-apart",
                "Reverse Snow Angel",
                &["Upper Back"],
                "Keep shoulders away from your ears.",
            ),
        ],
        ("lower", false) => vec![
            exercise(
                "Goblet Squat",
                "Leg Press",
                &["Quads", "Glutes"],
                "Keep your chest tall and knees tracking over toes.",
            ),
            exercise(
                "Romanian Deadlift",
                "Dumbbell Romanian Deadlift",
                &["Hamstrings", "Glutes"],
                "Push hips back with a flat back.",
            ),
            exercise(
                "Leg Press",
                "Hack Squat",
                &["Quads", "Glutes"],
                "Do not let your lower back round off the pad.",
            ),
            exercise(
                "Reverse Lunge",
                "Walking Lunge",
                &["Quads", "Glutes"],
                "Take a controlled step and stay balanced.",
            ),
            exercise(
                "Standing Calf Raise",
                "Seated Calf Raise",
                &["Calves"],
                "Lower slowly for a full stretch.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Brace your abs and breathe steadily.",
            ),
        ],
        ("lower", true) => vec![
            exercise(
                "Bodyweight Squat",
                "Chair Squat",
                &["Quads", "Glutes"],
                "Keep chest tall with knees over toes.",
            ),
            exercise(
                "Split Squat",
                "Step-up",
                &["Quads", "Glutes"],
                "Use a chair for balance if needed.",
            ),
            exercise(
                "Glute Bridge",
                "Single-leg Glute Bridge",
                &["Glutes", "Hamstrings"],
                "Drive hips up without arching your back.",
            ),
            exercise(
                "Reverse Lunge",
                "Step-back Lunge",
                &["Quads", "Glutes"],
                "Step back under control and keep your torso tall.",
            ),
            exercise(
                "Wall Sit",
                "Standing Calf Raise",
                &["Quads", "Calves"],
                "Stop if knee pain increases.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Brace your abs and breathe steadily.",
            ),
        ],
        ("full", false) => vec![
            exercise(
                "Goblet Squat",
                "Leg Press",
                &["Quads", "Glutes"],
                "Use a comfortable depth and keep your back tall.",
            ),
            exercise(
                "Barbell Bench Press",
                "Dumbbell Bench Press",
                &["Chest", "Triceps"],
                "Lower the bar under control to mid-chest.",
            ),
            exercise(
                "One-Arm Dumbbell Row",
                "Seated Cable Row",
                &["Back", "Biceps"],
                "Pull toward your hip and squeeze your back.",
            ),
            exercise(
                "Seated Dumbbell Shoulder Press",
                "Machine Shoulder Press",
                &["Shoulders"],
                "Keep ribs down and press smoothly.",
            ),
            exercise(
                "Romanian Deadlift",
                "Dumbbell Romanian Deadlift",
                &["Hamstrings", "Glutes"],
                "Hinge at hips with a flat back.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Keep a straight line and breathe steadily.",
            ),
        ],
        _ => vec![
            exercise(
                "Bodyweight Squat",
                "Chair Squat",
                &["Quads", "Glutes"],
                "Sit back with knees tracking over toes.",
            ),
            exercise(
                "Push-up",
                "Incline Push-up",
                &["Chest", "Triceps"],
                "Keep your body straight and lower under control.",
            ),
            exercise(
                "Doorframe Towel Row",
                "Table Inverted Row",
                &["Back", "Biceps"],
                "Pull your chest toward the frame with elbows down.",
            ),
            exercise(
                "Split Squat",
                "Step-up",
                &["Quads", "Glutes"],
                "Keep your front foot flat and torso tall.",
            ),
            exercise(
                "Glute Bridge",
                "Single-leg Glute Bridge",
                &["Glutes", "Hamstrings"],
                "Drive through your heels and squeeze at the top.",
            ),
            exercise(
                "Plank",
                "Dead Bug",
                &["Core"],
                "Brace your abs and keep a straight line.",
            ),
        ],
    }
}

fn split_patterns(days: usize, experience: &str) -> Vec<&'static str> {
    let beginner = experience.eq_ignore_ascii_case("beginner");
    match days {
        1 => vec!["full"],
        2 => vec!["full", "full"],
        3 if beginner => vec!["full", "full", "full"],
        3 => vec!["push", "pull", "legs"],
        4 => vec!["upper", "lower", "upper", "lower"],
        5 => vec!["push", "pull", "legs", "upper", "lower"],
        6 => vec!["push", "pull", "legs", "push", "pull", "legs"],
        _ => vec!["push", "pull", "legs", "upper", "lower", "full", "full"],
    }
}

fn pattern_meta(pattern: &str) -> (&'static str, &'static str) {
    match pattern {
        "push" => ("Push Day", "Chest • Shoulders • Triceps"),
        "pull" => ("Pull Day", "Back • Biceps • Core"),
        "legs" => ("Leg Day", "Quads • Hamstrings • Glutes"),
        "upper" => ("Upper Body", "Chest • Back • Shoulders • Arms"),
        "lower" => ("Lower Body", "Quads • Hamstrings • Glutes • Calves"),
        _ => ("Full Body", "Full body strength • Core"),
    }
}

fn goal_settings(goal: &str, health: &[String]) -> (&'static str, &'static str, &'static str) {
    let conditions = clean_health(health);
    let cardio_caution = conditions.iter().any(|item| {
        matches!(
            item.as_str(),
            "heart_disease" | "heart" | "bp" | "hypertension" | "asthma"
        )
    });
    let joint_caution = conditions
        .iter()
        .any(|item| matches!(item.as_str(), "joint" | "arthritis"));

    let (mut reps, rest, goal_note) = match goal.trim().to_ascii_lowercase().as_str() {
        "strength" => (
            "4–6",
            "2–3 min",
            "Prioritise clean form and take full rest before heavy sets.",
        ),
        "fat_loss" => (
            "12–15",
            "45–60s",
            "Keep rest short and add a 10-minute brisk walk after training.",
        ),
        "recomp" => (
            "10–12",
            "60–75s",
            "Leave 1–2 reps in reserve and keep protein consistent.",
        ),
        "general" => (
            "8–12",
            "60–75s",
            "Stay consistent and stop each set with 2 reps in reserve.",
        ),
        _ => (
            "8–12",
            "75–90s",
            "Progress weight or reps slowly each week and keep protein consistent.",
        ),
    };
    if cardio_caution || joint_caution {
        reps = if joint_caution { "8–12" } else { "10–12" };
    }
    let rest = if cardio_caution { "75–90s" } else { rest };
    (reps, rest, goal_note)
}

/// Build a workout split for the user's goal, place, experience, days and
/// health conditions.
pub fn workout_plan(
    goal: &str,
    place: &str,
    experience: &str,
    days: i64,
    health: &[String],
) -> Value {
    let day_count = days.clamp(1, 7) as usize;
    let patterns = split_patterns(day_count, experience);
    let (reps, rest, goal_note) = goal_settings(goal, health);
    let beginner = experience.eq_ignore_ascii_case("beginner");
    let advanced = experience.eq_ignore_ascii_case("advanced");
    let conditions = clean_health(health);
    let cardio_caution = conditions.iter().any(|item| {
        matches!(
            item.as_str(),
            "heart_disease" | "heart" | "bp" | "hypertension" | "asthma"
        )
    });
    let joint_caution = conditions
        .iter()
        .any(|item| matches!(item.as_str(), "joint" | "arthritis"));
    let caution = health_caution(health);

    let mut seen: HashMap<&'static str, usize> = HashMap::new();
    let mut out = Vec::with_capacity(day_count);

    for (index, pattern) in patterns.iter().enumerate() {
        let occurrence = seen.entry(pattern).or_insert(0);
        let title_base = pattern_meta(pattern);
        let title = if *occurrence == 0 {
            title_base.0.to_string()
        } else {
            format!("{} {}", title_base.0, (b'A' + *occurrence as u8) as char)
        };
        let pool = exercise_pool(pattern, place);
        let limit = if beginner {
            4
        } else if advanced {
            pool.len().min(6)
        } else {
            pool.len().min(5)
        };
        let offset = (*occurrence * 2) % pool.len();
        let sets = if advanced {
            4
        } else if beginner {
            2
        } else {
            3
        };
        let sets = if cardio_caution || joint_caution {
            sets.min(3)
        } else if goal.eq_ignore_ascii_case("strength") && advanced {
            5
        } else {
            sets
        };

        let mut exercises = Vec::with_capacity(limit);
        for slot in 0..limit {
            let def = &pool[(slot + offset) % pool.len()];
            let mut tip = def.tip.to_string();
            if slot == 0 {
                if let Some(caution) = &caution {
                    tip.push(' ');
                    tip.push_str(caution);
                }
                if index == 0 {
                    tip.push(' ');
                    tip.push_str(goal_note);
                }
            }
            exercises.push(json!({
                "name": def.name,
                "sets": sets,
                "reps": reps,
                "rest": rest,
                "muscles": def.muscles,
                "tips": tip,
                "alt": def.alt,
            }));
        }
        out.push(json!({
            "title": title,
            "focus": title_base.1,
            "exercises": exercises,
        }));
        *occurrence += 1;
    }
    Value::Array(out)
}

// ---------------------------------------------------------------------------
// Advice templates
// ---------------------------------------------------------------------------

fn condition_list(health: &[String]) -> String {
    clean_health(health)
        .into_iter()
        .map(|item| match item.as_str() {
            "bp" | "hypertension" => "blood pressure".to_string(),
            "heart_disease" | "heart" => "heart health".to_string(),
            "joint" | "arthritis" => "joint health".to_string(),
            "other" => "your health condition".to_string(),
            other => other.replace('_', " "),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Build a short string-array BMI advice plan.
pub fn bmi_advice(bmi: f64, goal: &str, diet: &str, place: &str, health: &[String]) -> Value {
    let bmi = if bmi.is_finite() && bmi > 0.0 {
        bmi
    } else {
        21.0
    };
    let range = if bmi < 18.5 {
        "underweight range; focus on regular meals, strength training and a doctor check if it persists"
    } else if bmi < 25.0 {
        "healthy range; aim to maintain strength and steady habits"
    } else if bmi < 30.0 {
        "overweight range; a moderate calorie deficit with consistent training helps"
    } else {
        "obese range; start gently and speak to a doctor before intense exercise"
    };
    let goal_tip = match goal.trim().to_ascii_lowercase().as_str() {
        "fat_loss" => "For fat loss, keep a small calorie deficit, walk daily and protect muscle with 3 strength sessions a week.",
        "muscle_gain" => "For muscle gain, add a modest calorie surplus, progressively overload and keep protein steady across meals.",
        "strength" => "For strength, practise the main lifts with clean form, rest fully between hard sets and increase weight gradually.",
        "recomp" => "For recomposition, train consistently, keep protein high and track waist plus strength instead of chasing quick scale drops.",
        _ => "For general health, aim for 150 minutes of brisk activity a week plus two strength sessions.",
    };
    let protein_foods = match diet_kind(diet) {
        DietKind::Veg => "dal, rajma, chole, paneer, curd, soya and sprouts",
        DietKind::Egg => "eggs, dal, paneer, curd, soya and sprouts",
        DietKind::NonVeg => "eggs, chicken, fish, dal, curd and paneer",
    };
    let place_tip = if place.eq_ignore_ascii_case("home") {
        "At home, use bodyweight, resistance bands or filled water bottles and progress slowly."
    } else {
        "At the gym, start with 2–3 sets per exercise and add weight only when form stays clean."
    };

    let mut tips = vec![
        format!("BMI is about {bmi:.1}, which falls in the {range}."),
        format!("{goal_tip} {place_tip}"),
        format!("Build each meal around affordable protein such as {protein_foods}, and pair it with whole grains and vegetables."),
    ];
    let conditions = condition_list(health);
    if !conditions.is_empty() {
        tips.push(format!(
            "Because of {conditions}, keep portions and exercise intensity in line with your doctor's advice."
        ));
    }
    Value::Array(tips.into_iter().map(Value::String).collect())
}

/// Build a short string-array sleep advice plan.
pub fn sleep_advice(goal: &str, experience: &str, health: &[String]) -> Value {
    let goal_tip = match goal.trim().to_ascii_lowercase().as_str() {
        "fat_loss" => "Keep a consistent 7–9 hour sleep window; short sleep can make hunger and cravings harder to manage.",
        "muscle_gain" => "Aim for 7–9 hours of sleep so your muscles and nervous system can recover between strength sessions.",
        "strength" => "Protect 7–9 hours of sleep before heavy sessions and keep the same wake time even on weekends.",
        "recomp" => "Sleep 7–9 hours most nights; recovery helps you keep training quality high while your body recomposes.",
        _ => "Aim for 7–9 hours of sleep most nights and keep a regular sleep and wake time.",
    };
    let exp_tip = if experience.eq_ignore_ascii_case("beginner") {
        "Do not add extra training days to make up for poor sleep; keep steps and stretching gentle instead."
    } else {
        "On low-sleep days, reduce volume or intensity slightly instead of pushing through tired sets."
    };
    let mut tips = vec![
        goal_tip.to_string(),
        exp_tip.to_string(),
        "Wind down 30 minutes before bed: dim screens, avoid heavy meals and late caffeine, and keep your room cool and dark.".to_string(),
    ];
    let conditions = condition_list(health);
    if !conditions.is_empty() {
        let note = if conditions.contains("blood pressure") || conditions.contains("heart health") {
            "If you snore loudly, gasp during sleep or wake unrefreshed, ask a doctor about sleep quality."
        } else {
            "Keep a regular sleep routine and follow your doctor's advice for your health condition."
        };
        tips.push(note.to_string());
    }
    Value::Array(tips.into_iter().map(Value::String).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn meal_week_has_seven_distinct_days_and_four_meals() {
        let plan = meal_week("2026-01-05", "veg", 150, &[]);
        let days = plan.as_array().expect("array");
        assert_eq!(days.len(), 7);
        let mut menus = HashSet::new();
        for day in days {
            let meals = day["meals"].as_array().expect("meals");
            assert_eq!(meals.len(), 4);
            let mut menu = String::new();
            for meal in meals {
                assert!(!meal["name"].as_str().unwrap().is_empty());
                let items = meal["items"].as_str().unwrap();
                assert!(!items.is_empty());
                assert!(meal["kcal"].as_u64().unwrap() > 0);
                assert!(meal["protein"].as_u64().unwrap() > 0);
                menu.push_str(items);
            }
            assert!(menus.insert(menu));
        }
    }

    #[test]
    fn meal_week_respects_diet_and_maps_egg_to_nonveg_wrapper() {
        let veg = meal_week("2026-01-05", "veg", 150, &[]);
        let veg_text = veg.to_string().to_ascii_lowercase();
        for forbidden in ["chicken", "fish", "egg"] {
            assert!(!veg_text.contains(forbidden));
        }
        assert_eq!(veg[0]["diet"], "veg");

        let egg = meal_week("2026-01-05", "egg", 150, &[]);
        assert_eq!(egg[0]["diet"], "nonveg");
        let egg_text = egg.to_string().to_ascii_lowercase();
        assert!(egg_text.contains("boiled egg"));
        assert!(!egg_text.contains("chicken"));
        assert!(!egg_text.contains("fish"));

        let nonveg = meal_week("2026-01-05", "nonveg", 150, &[]);
        assert_eq!(nonveg[0]["diet"], "nonveg");
        let nonveg_text = nonveg.to_string().to_ascii_lowercase();
        assert!(nonveg_text.contains("chicken") || nonveg_text.contains("fish"));
    }

    #[test]
    fn meal_health_note_is_added_without_meat_for_veg() {
        let plan = meal_week("2026-01-05", "veg", 150, &["diabetes".into(), "bp".into()]);
        let text = plan.to_string().to_ascii_lowercase();
        assert!(text.contains("no added sugar"));
        assert!(text.contains("low salt"));
    }

    #[test]
    fn workout_plan_has_days_and_safe_health_notes() {
        for days in [1, 3, 4, 5, 6] {
            let plan = workout_plan("muscle_gain", "home", "beginner", days, &[]);
            assert_eq!(plan.as_array().unwrap().len(), days as usize);
            for day in plan.as_array().unwrap() {
                assert!(!day["title"].as_str().unwrap().is_empty());
                let exercises = day["exercises"].as_array().unwrap();
                assert!(!exercises.is_empty());
                for item in exercises {
                    for key in ["name", "reps", "rest", "tips", "alt"] {
                        assert!(!item[key].as_str().unwrap().is_empty());
                    }
                    assert!(item["sets"].as_u64().unwrap() >= 2);
                    assert!(!item["muscles"].as_array().unwrap().is_empty());
                }
            }
        }
        let cautious = workout_plan("strength", "gym", "advanced", 4, &["heart_disease".into()]);
        let text = cautious.to_string().to_ascii_lowercase();
        assert!(text.contains("medical clearance"));
        assert!(!text.contains("\"reps\":\"4–6\""));
    }

    #[test]
    fn advice_is_non_empty_string_arrays() {
        for plan in [
            bmi_advice(24.0, "fat_loss", "veg", "home", &[]),
            bmi_advice(31.0, "muscle_gain", "nonveg", "gym", &["bp".into()]),
            sleep_advice("strength", "beginner", &[]),
            sleep_advice("general", "advanced", &["diabetes".into()]),
        ] {
            let items = plan.as_array().expect("advice array");
            assert!(!items.is_empty());
            assert!(items
                .iter()
                .all(|item| item.as_str().is_some_and(|text| !text.trim().is_empty())));
        }
    }
}
