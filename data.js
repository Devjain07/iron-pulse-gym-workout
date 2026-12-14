(function (global) {
  'use strict';

  const CATEGORIES = [
    { id: 'chest', label: 'Chest', color: '#f97316' },
    { id: 'legs', label: 'Legs', color: '#10b981' },
    { id: 'upper', label: 'Upper Body', color: '#3b82f6' },
    { id: 'lower', label: 'Lower Body', color: '#14b8a6' },
    { id: 'abs', label: 'Abs & Core', color: '#a855f7' },
    { id: 'cardio', label: 'Fat Burn / Cardio', color: '#ef4444' },
  ];

  const EXERCISE_CATALOG = [
    // Chest
    {
      id: 'bench-press',
      name: 'Barbell Bench Press',
      category: 'chest',
      equipment: 'Barbell & Bench',
      type: 'strength',
      defaultSets: 4,
      defaultReps: 8,
      defaultWeightKg: 50,
      defaultRestSec: 90,
      tip: 'Retract shoulder blades, plant feet, lower bar to mid-chest with control.',
    },
    {
      id: 'incline-db-press',
      name: 'Incline Dumbbell Press',
      category: 'chest',
      equipment: 'Dumbbells & Incline Bench',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 10,
      defaultWeightKg: 18,
      defaultRestSec: 75,
      tip: 'Set bench to 30-45 degrees and keep elbows tucked around 45 degrees.',
    },
    {
      id: 'cable-crossover',
      name: 'Cable Chest Crossover',
      category: 'chest',
      equipment: 'Cable Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 15,
      defaultRestSec: 60,
      tip: 'Slight bend in elbows, squeeze chest together at the bottom of the arc.',
    },
    {
      id: 'db-flyes',
      name: 'Dumbbell Chest Flyes',
      category: 'chest',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 12,
      defaultRestSec: 60,
      tip: 'Lower with a wide hug motion until you feel a clean chest stretch.',
    },
    {
      id: 'push-ups',
      name: 'Push-Ups',
      category: 'chest',
      equipment: 'Bodyweight',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      tip: 'Keep a rigid plank line from head to heels; full chest-to-floor range.',
    },
    {
      id: 'chest-dips',
      name: 'Weighted / Assisted Chest Dips',
      category: 'chest',
      equipment: 'Dip Station',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 10,
      defaultWeightKg: 0,
      defaultRestSec: 75,
      tip: 'Lean torso slightly forward to emphasize lower chest fibers.',
    },

    // Legs
    {
      id: 'back-squat',
      name: 'Barbell Back Squat',
      category: 'legs',
      equipment: 'Barbell & Rack',
      type: 'strength',
      defaultSets: 4,
      defaultReps: 8,
      defaultWeightKg: 60,
      defaultRestSec: 120,
      tip: 'Brace core, break at hips and knees together, drive through mid-foot.',
    },
    {
      id: 'leg-press',
      name: '45° Leg Press',
      category: 'legs',
      equipment: 'Leg Press Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 100,
      defaultRestSec: 90,
      tip: 'Do not lock knees at the top; keep lower back pressed into the pad.',
    },
    {
      id: 'walking-lunges',
      name: 'Dumbbell Walking Lunges',
      category: 'legs',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 12,
      defaultRestSec: 75,
      tip: 'Take controlled strides so front knee tracks cleanly over toes.',
    },
    {
      id: 'leg-extension',
      name: 'Seated Leg Extension',
      category: 'legs',
      equipment: 'Leg Extension Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 35,
      defaultRestSec: 60,
      tip: 'Pause for 1 second at full extension to isolate the quadriceps.',
    },
    {
      id: 'lying-leg-curl',
      name: 'Lying Hamstring Curl',
      category: 'legs',
      equipment: 'Leg Curl Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 30,
      defaultRestSec: 60,
      tip: 'Keep hips pressed flat on the bench throughout the curl.',
    },
    {
      id: 'standing-calf-raise',
      name: 'Standing Calf Raise',
      category: 'legs',
      equipment: 'Calf Raise Machine',
      type: 'strength',
      defaultSets: 4,
      defaultReps: 15,
      defaultWeightKg: 40,
      defaultRestSec: 45,
      tip: 'Full stretch at the bottom, strong 1-second pause on tiptoes.',
    },

    // Upper Body
    {
      id: 'lat-pulldown',
      name: 'Wide-Grip Lat Pulldown',
      category: 'upper',
      equipment: 'Cable Machine',
      type: 'strength',
      defaultSets: 4,
      defaultReps: 10,
      defaultWeightKg: 45,
      defaultRestSec: 75,
      tip: 'Pull elbows down toward your pockets; avoid swinging your torso.',
    },
    {
      id: 'seated-cable-row',
      name: 'Seated Cable Row',
      category: 'upper',
      equipment: 'Cable Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 45,
      defaultRestSec: 75,
      tip: 'Keep chest tall and squeeze shoulder blades together at the end.',
    },
    {
      id: 'barbell-row',
      name: 'Bent-Over Barbell Row',
      category: 'upper',
      equipment: 'Barbell',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 10,
      defaultWeightKg: 45,
      defaultRestSec: 90,
      tip: 'Hinge to ~45 degrees with a flat back; pull bar toward lower ribs.',
    },
    {
      id: 'ohp-db',
      name: 'Overhead Dumbbell Press',
      category: 'upper',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 10,
      defaultWeightKg: 14,
      defaultRestSec: 75,
      tip: 'Brace abs tight so your lower back does not arch overhead.',
    },
    {
      id: 'lateral-raises',
      name: 'Dumbbell Lateral Raises',
      category: 'upper',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 7,
      defaultRestSec: 45,
      tip: 'Lead with elbows slightly ahead of torso up to shoulder height.',
    },
    {
      id: 'db-bicep-curl',
      name: 'Alternating Bicep Curls',
      category: 'upper',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 12,
      defaultRestSec: 60,
      tip: 'Pin elbows to your sides and control the lowering phase.',
    },
    {
      id: 'hammer-curls',
      name: 'Dumbbell Hammer Curls',
      category: 'upper',
      equipment: 'Dumbbells',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 12,
      defaultRestSec: 60,
      tip: 'Neutral palms facing each other to build biceps and forearms.',
    },
    {
      id: 'tricep-pushdown',
      name: 'Tricep Rope Pushdown',
      category: 'upper',
      equipment: 'Cable Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 20,
      defaultRestSec: 60,
      tip: 'Keep upper arms locked vertically and split the rope at the bottom.',
    },
    {
      id: 'face-pulls',
      name: 'Cable Face Pulls',
      category: 'upper',
      equipment: 'Cable Rope',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 18,
      defaultRestSec: 45,
      tip: 'Pull rope toward forehead with thumbs pointing backward for posture.',
    },

    // Lower Body
    {
      id: 'romanian-deadlift',
      name: 'Romanian Deadlift (RDL)',
      category: 'lower',
      equipment: 'Barbell or Dumbbells',
      type: 'strength',
      defaultSets: 4,
      defaultReps: 10,
      defaultWeightKg: 55,
      defaultRestSec: 90,
      tip: 'Push hips straight back with soft knees until you feel a deep hamstring stretch.',
    },
    {
      id: 'bulgarian-split-squat',
      name: 'Bulgarian Split Squat',
      category: 'lower',
      equipment: 'Dumbbells & Bench',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 10,
      defaultWeightKg: 12,
      defaultRestSec: 75,
      tip: 'Keep front shin vertical and torso slightly hinged for glutes & quads.',
    },
    {
      id: 'hip-thrust',
      name: 'Barbell Hip Thrust',
      category: 'lower',
      equipment: 'Barbell & Bench',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 60,
      defaultRestSec: 90,
      tip: 'Tuck chin slightly, drive through heels, squeeze glutes for 1 second at top.',
    },
    {
      id: 'step-ups',
      name: 'Weighted Box Step-Ups',
      category: 'lower',
      equipment: 'Dumbbells & Box',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 10,
      defaultRestSec: 60,
      tip: 'Drive strictly through the top leg without pushing off the back foot.',
    },
    {
      id: 'seated-calf-raise',
      name: 'Seated Calf Raise',
      category: 'lower',
      equipment: 'Seated Calf Machine',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 30,
      defaultRestSec: 45,
      tip: 'Smooth tempo with a full stretch at the bottom of every rep.',
    },

    // Abs & Core
    {
      id: 'hanging-leg-raises',
      name: 'Hanging Leg Raises',
      category: 'abs',
      equipment: 'Pull-Up Bar',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 12,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      tip: 'Curl pelvis upward toward ribs instead of swinging legs with momentum.',
    },
    {
      id: 'cable-crunches',
      name: 'Kneeling Cable Crunches',
      category: 'abs',
      equipment: 'Cable Rope',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 15,
      defaultWeightKg: 25,
      defaultRestSec: 60,
      tip: 'Flex spine downward while keeping hips stationary above knees.',
    },
    {
      id: 'plank-hold',
      name: 'Forearm Plank Hold (Seconds)',
      category: 'abs',
      equipment: 'Mat',
      type: 'timed',
      defaultSets: 3,
      defaultReps: 45,
      defaultWeightKg: 0,
      defaultRestSec: 45,
      tip: 'Log hold duration in the Reps column (seconds). Brace glutes and abs.',
    },
    {
      id: 'russian-twists',
      name: 'Weighted Russian Twists',
      category: 'abs',
      equipment: 'Medicine Ball / Plate',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 20,
      defaultWeightKg: 8,
      defaultRestSec: 45,
      tip: 'Rotate through the ribcage side-to-side while keeping chest proud.',
    },
    {
      id: 'bicycle-crunches',
      name: 'Bicycle Crunches',
      category: 'abs',
      equipment: 'Mat',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 20,
      defaultWeightKg: 0,
      defaultRestSec: 45,
      tip: 'Slow, deliberate elbow-to-opposite-knee rotation without pulling your neck.',
    },
    {
      id: 'mountain-climbers',
      name: 'Mountain Climbers (Seconds)',
      category: 'abs',
      equipment: 'Mat',
      type: 'timed',
      defaultSets: 3,
      defaultReps: 40,
      defaultWeightKg: 0,
      defaultRestSec: 45,
      tip: 'Fast alternating knee drives in a solid plank position to burn calories.',
    },

    // Fat Burn / Cardio (Reduce Weight)
    {
      id: 'incline-treadmill',
      name: 'Incline Treadmill Walk (Minutes)',
      category: 'cardio',
      equipment: 'Treadmill',
      type: 'cardio',
      defaultSets: 1,
      defaultReps: 20,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      caloriesPerMin: 8.5,
      tip: 'Set incline 8-12% at 5 km/h (3.1 mph); log duration in minutes.',
    },
    {
      id: 'hiit-sprints',
      name: 'HIIT Treadmill / Bike Intervals (Min)',
      category: 'cardio',
      equipment: 'Treadmill or Spin Bike',
      type: 'cardio',
      defaultSets: 1,
      defaultReps: 15,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      caloriesPerMin: 12,
      tip: 'Alternate 30s hard effort with 60s easy recovery to maximize fat loss.',
    },
    {
      id: 'rowing-machine',
      name: 'Rowing Machine Conditioning (Min)',
      category: 'cardio',
      equipment: 'Rower',
      type: 'cardio',
      defaultSets: 1,
      defaultReps: 15,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      caloriesPerMin: 10.5,
      tip: 'Push with legs first, hinge back, then pull handle to lower chest.',
    },
    {
      id: 'jump-rope',
      name: 'Jump Rope Fat Burner (Min)',
      category: 'cardio',
      equipment: 'Jump Rope',
      type: 'cardio',
      defaultSets: 3,
      defaultReps: 3,
      defaultWeightKg: 0,
      defaultRestSec: 45,
      caloriesPerMin: 11.5,
      tip: 'Stay light on the balls of your feet with compact wrist turns.',
    },
    {
      id: 'stair-climber',
      name: 'Stair Climber Burn (Min)',
      category: 'cardio',
      equipment: 'StairMaster',
      type: 'cardio',
      defaultSets: 1,
      defaultReps: 15,
      defaultWeightKg: 0,
      defaultRestSec: 60,
      caloriesPerMin: 9.5,
      tip: 'Avoid leaning heavily on the handrails so legs and glutes do the work.',
    },
    {
      id: 'kb-swings',
      name: 'Kettlebell Swings (Fat Burn)',
      category: 'cardio',
      equipment: 'Kettlebell',
      type: 'strength',
      defaultSets: 3,
      defaultReps: 20,
      defaultWeightKg: 16,
      defaultRestSec: 60,
      caloriesPerMin: 10,
      tip: 'Snap hips explosively forward; arms only guide the bell to chest height.',
    },
  ];

  // JS getDay(): 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
  const DEFAULT_PLAN = [
    {
      dayNumber: 1,
      weekdayIndex: 1, // Monday
      weekdayLabel: 'Mon',
      title: 'Chest & Triceps + Fat Burn',
      focus: 'Chest hypertrophy & calorie finisher',
      tags: ['chest', 'upper', 'cardio'],
      isRest: false,
      estimatedMinutes: 55,
      exercises: [
        { exerciseId: 'bench-press', targetSets: 4, targetReps: 8, restSec: 90 },
        { exerciseId: 'incline-db-press', targetSets: 3, targetReps: 10, restSec: 75 },
        { exerciseId: 'cable-crossover', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'tricep-pushdown', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'plank-hold', targetSets: 3, targetReps: 45, restSec: 45 },
        { exerciseId: 'incline-treadmill', targetSets: 1, targetReps: 15, restSec: 60 },
      ],
    },
    {
      dayNumber: 2,
      weekdayIndex: 2, // Tuesday
      weekdayLabel: 'Tue',
      title: 'Legs (Strength & Quads)',
      focus: 'Squats, lunges, hamstrings & calves',
      tags: ['legs'],
      isRest: false,
      estimatedMinutes: 60,
      exercises: [
        { exerciseId: 'back-squat', targetSets: 4, targetReps: 8, restSec: 120 },
        { exerciseId: 'leg-press', targetSets: 3, targetReps: 12, restSec: 90 },
        { exerciseId: 'walking-lunges', targetSets: 3, targetReps: 12, restSec: 75 },
        { exerciseId: 'lying-leg-curl', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'standing-calf-raise', targetSets: 4, targetReps: 15, restSec: 45 },
      ],
    },
    {
      dayNumber: 3,
      weekdayIndex: 3, // Wednesday
      weekdayLabel: 'Wed',
      title: 'Upper Body Complete',
      focus: 'Back, shoulders, biceps & posture',
      tags: ['upper'],
      isRest: false,
      estimatedMinutes: 55,
      exercises: [
        { exerciseId: 'lat-pulldown', targetSets: 4, targetReps: 10, restSec: 75 },
        { exerciseId: 'seated-cable-row', targetSets: 3, targetReps: 12, restSec: 75 },
        { exerciseId: 'ohp-db', targetSets: 3, targetReps: 10, restSec: 75 },
        { exerciseId: 'lateral-raises', targetSets: 3, targetReps: 15, restSec: 45 },
        { exerciseId: 'db-bicep-curl', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'face-pulls', targetSets: 3, targetReps: 15, restSec: 45 },
      ],
    },
    {
      dayNumber: 4,
      weekdayIndex: 4, // Thursday
      weekdayLabel: 'Thu',
      title: 'Abs, Core & Weight-Loss HIIT',
      focus: 'Core sculpting & high-burn cardio',
      tags: ['abs', 'cardio'],
      isRest: false,
      estimatedMinutes: 45,
      exercises: [
        { exerciseId: 'hanging-leg-raises', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'cable-crunches', targetSets: 3, targetReps: 15, restSec: 60 },
        { exerciseId: 'russian-twists', targetSets: 3, targetReps: 20, restSec: 45 },
        { exerciseId: 'mountain-climbers', targetSets: 3, targetReps: 40, restSec: 45 },
        { exerciseId: 'hiit-sprints', targetSets: 1, targetReps: 15, restSec: 60 },
        { exerciseId: 'jump-rope', targetSets: 3, targetReps: 3, restSec: 45 },
      ],
    },
    {
      dayNumber: 5,
      weekdayIndex: 5, // Friday
      weekdayLabel: 'Fri',
      title: 'Lower Body & Glute Power',
      focus: 'Posterior chain, unilateral legs & calves',
      tags: ['lower', 'legs'],
      isRest: false,
      estimatedMinutes: 55,
      exercises: [
        { exerciseId: 'romanian-deadlift', targetSets: 4, targetReps: 10, restSec: 90 },
        { exerciseId: 'bulgarian-split-squat', targetSets: 3, targetReps: 10, restSec: 75 },
        { exerciseId: 'hip-thrust', targetSets: 3, targetReps: 12, restSec: 90 },
        { exerciseId: 'leg-extension', targetSets: 3, targetReps: 15, restSec: 60 },
        { exerciseId: 'seated-calf-raise', targetSets: 3, targetReps: 15, restSec: 45 },
      ],
    },
    {
      dayNumber: 6,
      weekdayIndex: 6, // Saturday
      weekdayLabel: 'Sat',
      title: 'Full Upper Body + Metabolic Burn',
      focus: 'Upper compound supersets, abs & row burn',
      tags: ['upper', 'chest', 'abs', 'cardio'],
      isRest: false,
      estimatedMinutes: 55,
      exercises: [
        { exerciseId: 'push-ups', targetSets: 3, targetReps: 15, restSec: 60 },
        { exerciseId: 'barbell-row', targetSets: 3, targetReps: 10, restSec: 90 },
        { exerciseId: 'db-flyes', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'hammer-curls', targetSets: 3, targetReps: 12, restSec: 60 },
        { exerciseId: 'bicycle-crunches', targetSets: 3, targetReps: 20, restSec: 45 },
        { exerciseId: 'rowing-machine', targetSets: 1, targetReps: 15, restSec: 60 },
      ],
    },
    {
      dayNumber: 7,
      weekdayIndex: 0, // Sunday
      weekdayLabel: 'Sun',
      title: 'Active Recovery & Rest',
      focus: 'Mobility, 8k-10k steps & muscle recovery',
      tags: ['cardio'],
      isRest: true,
      estimatedMinutes: 25,
      exercises: [
        { exerciseId: 'incline-treadmill', targetSets: 1, targetReps: 20, restSec: 60 },
      ],
    },
  ];

  function toISODate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDays(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + delta);
    return toISODate(dt);
  }

  function getPlanDayForDate(plan, dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const weekday = new Date(y, m - 1, d).getDay();
    return plan.find((p) => p.weekdayIndex === weekday) || plan[0];
  }

  function findCatalogExercise(exerciseId, customExercises) {
    return (
      EXERCISE_CATALOG.find((e) => e.id === exerciseId) ||
      (customExercises || []).find((e) => e.id === exerciseId) ||
      null
    );
  }

  function buildWorkoutFromPlanDay(planDay, customExercises) {
    const exercises = (planDay.exercises || []).map((item) => {
      const cat = findCatalogExercise(item.exerciseId, customExercises);
      const setsCount = item.targetSets || (cat ? cat.defaultSets : 3);
      const repsCount = item.targetReps || (cat ? cat.defaultReps : 10);
      const weightKg = cat ? cat.defaultWeightKg || 0 : 0;
      const sets = [];
      for (let i = 0; i < setsCount; i++) {
        sets.push({
          weight: weightKg,
          reps: repsCount,
          done: false,
        });
      }
      return {
        exerciseId: item.exerciseId,
        name: cat ? cat.name : item.name || item.exerciseId,
        category: cat ? cat.category : 'upper',
        type: cat ? cat.type : 'strength',
        restSec: item.restSec || (cat ? cat.defaultRestSec : 60),
        sets,
      };
    });

    return {
      dayNumber: planDay.dayNumber,
      dayTitle: planDay.title,
      isRest: Boolean(planDay.isRest),
      exercises,
    };
  }

  function createSampleHistory(todayStr, plan) {
    const logs = {};
    // Build realistic 14 days of logs (offset -13 to 0, leaving today partially ready or logged)
    const startWeight = 82.4;
    for (let offset = -13; offset <= -1; offset++) {
      const dateStr = addDays(todayStr, offset);
      const planDay = getPlanDayForDate(plan, dateStr);
      const progressFactor = (offset + 14) / 14;
      const bodyWeight = Number((startWeight - progressFactor * 1.4 + (offset % 2 === 0 ? 0.1 : -0.1)).toFixed(1));

      if (planDay.isRest) {
        logs[dateStr] = {
          date: dateStr,
          dayNumber: planDay.dayNumber,
          dayTitle: planDay.title,
          completed: true,
          isRest: true,
          bodyWeight,
          cardioMinutes: 25,
          caloriesBurned: 190,
          steps: 9400,
          waterLiters: 3.0,
          rpe: 4,
          notes: 'Active recovery walk + full-body foam rolling.',
          exercises: [
            {
              exerciseId: 'incline-treadmill',
              name: 'Incline Treadmill Walk (Minutes)',
              category: 'cardio',
              type: 'cardio',
              restSec: 60,
              sets: [{ weight: 0, reps: 25, done: true }],
            },
          ],
          updatedAt: new Date().toISOString(),
        };
        continue;
      }

      // Skip 1 missed day 9 days ago for realism
      if (offset === -9) {
        continue;
      }

      const weekBump = offset > -7 ? 2.5 : 0;
      const built = buildWorkoutFromPlanDay(planDay, []);
      built.exercises.forEach((ex) => {
        ex.sets = ex.sets.map((s, idx) => ({
          weight: ex.type === 'strength' && s.weight > 0 ? Number((s.weight + weekBump).toFixed(1)) : s.weight,
          reps: idx === ex.sets.length - 1 && ex.type === 'strength' ? s.reps + 1 : s.reps,
          done: true,
        }));
      });

      const hasCardio = built.exercises.some((e) => e.category === 'cardio');
      const cardioMins = hasCardio ? 22 : 12;
      const calories = hasCardio ? 430 : 340;

      logs[dateStr] = {
        date: dateStr,
        dayNumber: planDay.dayNumber,
        dayTitle: planDay.title,
        completed: true,
        isRest: false,
        bodyWeight,
        cardioMinutes: cardioMins,
        caloriesBurned: calories,
        steps: 8500 + ((Math.abs(offset) * 350) % 2500),
        waterLiters: 2.8 + (offset % 2 === 0 ? 0.4 : 0),
        rpe: 7 + (Math.abs(offset) % 2),
        notes: offset > -7 ? 'Felt stronger than last week — clean form on final sets.' : 'Solid session, kept rest times tight.',
        exercises: built.exercises,
        updatedAt: new Date().toISOString(),
      };
    }

    return logs;
  }

  const DEFAULT_PROFILE = {
    fullName: '',
    age: 26,
    gender: 'male',
    heightCm: 175,
    startWeightKg: 82.4,
    currentWeightKg: 81.0,
    targetWeightKg: 75.0,
    activityLevel: 'moderate',
    primaryGoal: 'fat-loss',
    weeklyGoalDays: 6,
    dailyStepsGoal: 9000,
    dailyWaterGoalL: 3.0,
    dailyCalorieBurnGoal: 400,
    experienceLevel: 'intermediate',
    bio: '',
  };

  function computeHealthMetrics(profile, latestLoggedWeightKg) {
    const p = { ...DEFAULT_PROFILE, ...(profile || {}) };
    const weightKg = Number(latestLoggedWeightKg) > 0 ? Number(latestLoggedWeightKg) : Number(p.currentWeightKg) || 0;
    const heightM = (Number(p.heightCm) || 0) / 100;

    let bmi = null;
    let bmiCategory = 'Enter height & weight';
    let bmiClass = 'neutral';
    if (weightKg > 0 && heightM > 0.5) {
      bmi = Math.round((weightKg / (heightM * heightM)) * 10) / 10;
      if (bmi < 18.5) {
        bmiCategory = 'Underweight';
        bmiClass = 'info';
      } else if (bmi < 25) {
        bmiCategory = 'Healthy Weight';
        bmiClass = 'good';
      } else if (bmi < 30) {
        bmiCategory = 'Overweight';
        bmiClass = 'warn';
      } else {
        bmiCategory = 'Obese';
        bmiClass = 'danger';
      }
    }

    // Mifflin-St Jeor BMR
    let bmr = null;
    let tdee = null;
    let recommendedIntake = null;
    if (weightKg > 0 && Number(p.heightCm) > 0 && Number(p.age) > 0) {
      const base = 10 * weightKg + 6.25 * Number(p.heightCm) - 5 * Number(p.age);
      bmr = Math.round(p.gender === 'female' ? base - 161 : base + 5);
      const multMap = {
        sedentary: 1.2,
        light: 1.375,
        moderate: 1.55,
        active: 1.725,
      };
      tdee = Math.round(bmr * (multMap[p.activityLevel] || 1.55));
      if (p.primaryGoal === 'fat-loss') {
        recommendedIntake = Math.max(1200, tdee - 450);
      } else if (p.primaryGoal === 'muscle-gain') {
        recommendedIntake = tdee + 250;
      } else {
        recommendedIntake = tdee;
      }
    }

    // Weight-loss / goal progress %
    const startW = Number(p.startWeightKg) || weightKg;
    const targetW = Number(p.targetWeightKg) || weightKg;
    let goalProgressPct = 0;
    if (startW !== targetW && weightKg > 0) {
      const totalDelta = startW - targetW;
      const achieved = startW - weightKg;
      goalProgressPct = Math.max(0, Math.min(100, Math.round((achieved / totalDelta) * 100)));
    }

    return {
      weightKg,
      bmi,
      bmiCategory,
      bmiClass,
      bmr,
      tdee,
      recommendedIntake,
      goalProgressPct,
    };
  }

  const EXERCISE_MACHINE_MAP = {
    'bench-press': 'assets/machines/bench-press.jpg',
    'chest-dips': 'assets/machines/bench-press.jpg',
    'push-ups': 'assets/machines/bench-press.jpg',
    'cable-crossover': 'assets/machines/cable-tower.jpg',
    'lat-pulldown': 'assets/machines/cable-tower.jpg',
    'seated-cable-row': 'assets/machines/cable-tower.jpg',
    'tricep-pushdown': 'assets/machines/cable-tower.jpg',
    'face-pulls': 'assets/machines/cable-tower.jpg',
    'cable-crunches': 'assets/machines/cable-tower.jpg',
    'back-squat': 'assets/machines/squat-rack.jpg',
    'barbell-row': 'assets/machines/squat-rack.jpg',
    'romanian-deadlift': 'assets/machines/squat-rack.jpg',
    'hip-thrust': 'assets/machines/squat-rack.jpg',
    'leg-press': 'assets/machines/leg-press.jpg',
    'leg-extension': 'assets/machines/leg-machine.jpg',
    'lying-leg-curl': 'assets/machines/leg-machine.jpg',
    'standing-calf-raise': 'assets/machines/calf-raise.jpg',
    'seated-calf-raise': 'assets/machines/calf-raise.jpg',
    'incline-db-press': 'assets/machines/dumbbells.jpg',
    'db-flyes': 'assets/machines/dumbbells.jpg',
    'walking-lunges': 'assets/machines/dumbbells.jpg',
    'ohp-db': 'assets/machines/dumbbells.jpg',
    'lateral-raises': 'assets/machines/dumbbells.jpg',
    'db-bicep-curl': 'assets/machines/dumbbells.jpg',
    'hammer-curls': 'assets/machines/dumbbells.jpg',
    'bulgarian-split-squat': 'assets/machines/dumbbells.jpg',
    'step-ups': 'assets/machines/dumbbells.jpg',
    'hanging-leg-raises': 'assets/machines/abs-station.svg',
    'plank-hold': 'assets/machines/abs-station.svg',
    'russian-twists': 'assets/machines/abs-station.svg',
    'bicycle-crunches': 'assets/machines/abs-station.svg',
    'mountain-climbers': 'assets/machines/abs-station.svg',
    'incline-treadmill': 'assets/machines/treadmill-stair.jpg',
    'hiit-sprints': 'assets/machines/treadmill-stair.jpg',
    'stair-climber': 'assets/machines/treadmill-stair.jpg',
    'rowing-machine': 'assets/machines/rower-kettlebell.jpg',
    'jump-rope': 'assets/machines/rower-kettlebell.jpg',
    'kb-swings': 'assets/machines/rower-kettlebell.jpg',
  };

  const CATEGORY_FALLBACK_IMAGE = {
    chest: 'assets/machines/bench-press.jpg',
    legs: 'assets/machines/squat-rack.jpg',
    upper: 'assets/machines/cable-tower.jpg',
    lower: 'assets/machines/leg-press.jpg',
    abs: 'assets/machines/abs-station.svg',
    cardio: 'assets/machines/treadmill-stair.jpg',
  };

  function getExerciseImage(exerciseOrId, category) {
    const id = typeof exerciseOrId === 'string' ? exerciseOrId : exerciseOrId?.exerciseId || exerciseOrId?.id;
    const cat = category || (typeof exerciseOrId === 'object' ? exerciseOrId?.category : 'upper');
    return EXERCISE_MACHINE_MAP[id] || CATEGORY_FALLBACK_IMAGE[cat] || 'assets/machines/dumbbells.jpg';
  }

  const EXERCISE_GUIDES = {
    'bench-press': {
      muscles: 'Mid Chest · Front Delts · Triceps',
      breathing: 'Inhale lowering the bar · Exhale pressing up',
      steps: [
        'Lie flat on the bench with eyes directly under the barbell; plant feet firmly into the floor.',
        'Grip the bar slightly wider than shoulder-width, squeeze your shoulder blades together, and arch your upper back slightly.',
        'Unrack the bar over your chest, then lower it under control for 2–3 seconds until it lightly touches your mid-chest.',
        'Press forcefully straight back up without bouncing off your ribs, locking out smoothly at the top.',
      ],
    },
    'incline-db-press': {
      muscles: 'Upper Chest · Shoulders · Triceps',
      breathing: 'Inhale down · Exhale pressing overhead',
      steps: [
        'Set an adjustable bench to a 30°–45° incline and sit back with a dumbbell resting on each thigh.',
        'Kick the dumbbells up to shoulder height with palms facing forward and elbows tucked ~45° from your torso.',
        'Lower both dumbbells slowly until the heads reach outer-chest level and you feel a deep stretch.',
        'Press upward in a slight arc until the dumbbells nearly touch above your upper chest, then repeat.',
      ],
    },
    'cable-crossover': {
      muscles: 'Inner & Lower Chest',
      breathing: 'Inhale opening arms · Exhale squeezing together',
      steps: [
        'Set both cable pulleys above shoulder height, grab the handles, and step forward into a staggered stance.',
        'Keep a slight ~15° bend in your elbows and lean your torso slightly forward with chest proud.',
        'Sweep both hands downward and inward in a wide hugging arc until your wrists cross or meet in front of your waist.',
        'Hold the chest squeeze for 1 second, then return slowly to shoulder level while resisting the weight.',
      ],
    },
    'db-flyes': {
      muscles: 'Pectoralis Major (Outer & Inner Chest)',
      breathing: 'Inhale lowering wide · Exhale hugging up',
      steps: [
        'Lie flat on a bench holding two light-to-moderate dumbbells directly above your chest, palms facing each other.',
        'Keep a soft locked bend in your elbows (do not turn it into a press).',
        'Open your arms wide in a slow arc until your upper arms are roughly level with the bench and your chest stretches.',
        'Hug the dumbbells back up along the exact same arc and squeeze your chest together at the top.',
      ],
    },
    'push-ups': {
      muscles: 'Chest · Triceps · Anterior Core',
      breathing: 'Inhale lowering · Exhale pushing away',
      steps: [
        'Place hands slightly wider than shoulder-width on the floor and extend legs back into a rigid plank.',
        'Brace your abs and glutes so your hips neither sag nor pike upward.',
        'Lower your chest smoothly toward the floor with elbows angled ~45° back until just above the ground.',
        'Push through your palms to return to full arm extension while keeping your spine neutral.',
      ],
    },
    'chest-dips': {
      muscles: 'Lower Chest · Triceps · Front Delts',
      breathing: 'Inhale lowering · Exhale pressing up',
      steps: [
        'Grip parallel dip bars (or assisted dip handles), press up to straight arms, and cross your ankles behind you.',
        'Lean your torso forward ~20°–30° to shift tension from triceps onto your lower chest.',
        'Lower slowly until your upper arms are parallel to the floor (or slightly below) without shrugging shoulders.',
        'Drive firmly through your palms back to the top without snapping your elbows.',
      ],
    },
    'back-squat': {
      muscles: 'Quads · Glutes · Core',
      breathing: 'Deep belly breath before descent · Exhale past sticking point',
      steps: [
        'Set the barbell on the rack at upper-chest height; step under so it rests across your upper traps/rear delts.',
        'Unrack, step back two paces, and set feet shoulder-width apart with toes turned out ~15°–25°.',
        'Take a deep bracing breath, push hips back and bend knees together until thighs are at least parallel to the floor.',
        'Drive through your entire foot (mid-foot & heel) keeping chest up to stand tall.',
      ],
    },
    'leg-press': {
      muscles: 'Quads · Glutes · Hamstrings',
      breathing: 'Inhale lowering sled · Exhale pressing up',
      steps: [
        'Sit firmly against the backrest and place feet shoulder-width apart in the middle of the footplate.',
        'Press up slightly to disengage the safety catches, keeping knees soft—never lock them straight.',
        'Lower the sled slowly until your knees reach ~90° while keeping your lower back glued to the pad.',
        'Push smoothly through heels and mid-foot back to near-lockout without lifting your hips.',
      ],
    },
    'walking-lunges': {
      muscles: 'Quads · Glutes · Balance',
      breathing: 'Inhale stepping down · Exhale driving forward',
      steps: [
        'Hold dumbbells cleanly at your sides with shoulders back and chest tall.',
        'Take a controlled forward stride and lower your back knee straight down toward—just shy of—the floor.',
        'Keep your front shin vertical and front knee tracking in line with your toes.',
        'Push strongly through your front heel to bring your back leg forward into the next stride.',
      ],
    },
    'leg-extension': {
      muscles: 'Quadriceps (Front Thigh)',
      breathing: 'Exhale extending up · Inhale lowering',
      steps: [
        'Adjust the backrest so your knees align cleanly with the machine pivot axle and the shin pad rests above your ankles.',
        'Grip the side handles to anchor your hips firmly into the seat.',
        'Extend both legs smoothly until straight, squeezing your quads hard for 1 full second at the top.',
        'Lower the weight slowly over 2–3 seconds without letting the weight stack slam.',
      ],
    },
    'lying-leg-curl': {
      muscles: 'Hamstrings (Back Thigh)',
      breathing: 'Exhale curling up · Inhale extending',
      steps: [
        'Lie face down on the bench with your knees just off the edge and the roller pad resting above your heels.',
        'Hold the front handles and press your hips flat against the bench throughout every rep.',
        'Curl your heels explosively toward your glutes without lifting your pelvis off the pad.',
        'Pause briefly at peak contraction, then lower your legs slowly to full stretch.',
      ],
    },
    'standing-calf-raise': {
      muscles: 'Gastrocnemius (Upper Calves)',
      breathing: 'Inhale stretching down · Exhale rising onto toes',
      steps: [
        'Position shoulders under the pads and place the balls of your feet securely on the edge of the step block.',
        'Keep your knees almost straight (tiny micro-bend) and brace your core.',
        'Drop your heels down slowly for 2 seconds until you feel a full deep calf stretch.',
        'Press forcefully up onto your tiptoes as high as possible, pause 1 second, and repeat.',
      ],
    },
    'lat-pulldown': {
      muscles: 'Latissimus Dorsi · Upper Back · Biceps',
      breathing: 'Exhale pulling down · Inhale returning bar',
      steps: [
        'Adjust the thigh pad snug against your legs and grip the wide bar just outside shoulder width.',
        'Sit tall with a slight ~10° lean back, lifting your chest toward the bar.',
        'Initiate the pull by driving your shoulder blades down and elbows toward your hips until the bar reaches your upper chest.',
        'Control the bar smoothly back up until your arms and lats reach a full overhead stretch.',
      ],
    },
    'seated-cable-row': {
      muscles: 'Mid-Back · Rhomboids · Lats',
      breathing: 'Exhale pulling handle · Inhale extending forward',
      steps: [
        'Sit on the bench with knees slightly bent, feet braced on the footrests, and grab the V-handle.',
        'Sit upright with a flat neutral spine—avoid rounding your lower back.',
        'Pull the handle straight toward your lower ribs/navel while driving elbows close past your sides.',
        'Squeeze your shoulder blades together for 1 second, then extend arms smoothly forward without swinging.',
      ],
    },
    'barbell-row': {
      muscles: 'Lats · Traps · Rear Delts · Lower Back',
      breathing: 'Inhale at bottom · Exhale rowing bar to ribs',
      steps: [
        'Stand with feet hip-width apart, grip the barbell slightly wider than shoulders, and hinge hips back ~45°.',
        'Keep your back completely flat, chest proud, and core braced tight.',
        'Row the barbell toward your lower chest/upper stomach by pulling elbows upward and back.',
        'Lower the bar under control to arm’s length while keeping your torso angle locked.',
      ],
    },
    'ohp-db': {
      muscles: 'Shoulders (Deltoids) · Triceps',
      breathing: 'Exhale pressing overhead · Inhale lowering',
      steps: [
        'Sit upright on a bench (or stand tall) holding dumbbells at ear level with palms facing forward.',
        'Brace your abs and glutes tightly so your lower back stays neutral.',
        'Press both dumbbells straight upward until your arms are extended overhead without clanking weights together.',
        'Lower slowly back to ear height in 2 seconds before beginning the next rep.',
      ],
    },
    'lateral-raises': {
      muscles: 'Side Deltoids (Shoulder Width)',
      breathing: 'Exhale raising · Inhale lowering slowly',
      steps: [
        'Stand tall holding light dumbbells at your sides with a soft bend in your elbows.',
        'Raise both arms out to the sides (slightly angled forward ~15° in the scapular plane) until level with your shoulders.',
        'Lead with your elbows and pinkies slightly up—avoid shrugging your traps toward your ears.',
        'Lower smoothly over 2–3 seconds to keep constant tension on the side delts.',
      ],
    },
    'db-bicep-curl': {
      muscles: 'Biceps · Forearms',
      breathing: 'Exhale curling up · Inhale lowering',
      steps: [
        'Stand upright holding dumbbells at your sides with palms facing forward and elbows pinned to your ribs.',
        'Without swinging your torso or hips, curl one dumbbell upward toward your shoulder.',
        'Squeeze the bicep firmly at the top for a beat, keeping your wrist neutral.',
        'Lower the weight slowly all the way down to full arm extension before alternating.',
      ],
    },
    'hammer-curls': {
      muscles: 'Brachialis · Biceps · Forearms',
      breathing: 'Exhale curling up · Inhale lowering',
      steps: [
        'Stand tall holding dumbbells at your sides with palms facing inward toward your thighs (neutral grip).',
        'Keep your upper arms stationary against your torso.',
        'Curl the weights up toward your shoulders with thumbs leading upward.',
        'Pause briefly at the top, then lower slowly under full control.',
      ],
    },
    'tricep-pushdown': {
      muscles: 'Triceps (All 3 Heads)',
      breathing: 'Exhale pushing down · Inhale returning',
      steps: [
        'Attach a rope to a high cable pulley, step back slightly, and pin your upper arms vertically to your sides.',
        'Keep your chest tall and hinge slightly forward for stability.',
        'Extend your forearms downward and pull the rope ends apart at the bottom to fully lock out your triceps.',
        'Return slowly up until elbows reach ~90° without letting your upper arms drift forward.',
      ],
    },
    'face-pulls': {
      muscles: 'Rear Delts · Rotator Cuff · Upper Back',
      breathing: 'Exhale pulling to face · Inhale extending',
      steps: [
        'Set a rope attachment at upper-chest/eye level and hold it with thumbs pointing back toward you.',
        'Step back into a sturdy staggered stance with arms extended straight out.',
        'Pull the center of the rope toward your forehead while flaring elbows high and externally rotating hands.',
        'Hold the rear-shoulder squeeze for 1 second, then extend forward smoothly.',
      ],
    },
    'romanian-deadlift': {
      muscles: 'Hamstrings · Glutes · Lower Back',
      breathing: 'Inhale hinging down · Exhale driving hips forward',
      steps: [
        'Hold a barbell or dumbbells in front of your thighs with feet hip-width apart and knees softly unlocked.',
        'Keep your spine flat and shoulder blades pulled back; push your hips straight backward.',
        'Slide the bar close down your legs until you feel a strong hamstring stretch (usually mid-shin).',
        'Squeeze your glutes and drive your hips forward to return upright without hyperextending your lower back.',
      ],
    },
    'bulgarian-split-squat': {
      muscles: 'Quads · Glutes · Hip Stability',
      breathing: 'Inhale lowering · Exhale driving up',
      steps: [
        'Stand ~2 feet in front of a bench holding dumbbells and rest the top of one back foot on the bench behind you.',
        'Keep most of your weight on the front foot and torso slightly leaned forward for glute activation.',
        'Lower smoothly by bending your front knee until your front thigh is parallel to the floor.',
        'Drive forcefully through your front heel to stand back up; finish all reps on one leg before switching.',
      ],
    },
    'hip-thrust': {
      muscles: 'Glutes · Hamstrings',
      breathing: 'Inhale down · Exhale thrusting hips up',
      steps: [
        'Sit on the floor with your upper shoulder blades resting against a flat bench and a padded barbell across your hip crease.',
        'Plant feet flat shoulder-width apart so shins are vertical at the top.',
        'Tuck your chin slightly forward and drive through your heels to lift your hips until your torso is flat.',
        'Squeeze your glutes maximally for 1 second at the top, then lower hips smoothly under control.',
      ],
    },
    'step-ups': {
      muscles: 'Quads · Glutes · Balance',
      breathing: 'Exhale stepping up · Inhale stepping down',
      steps: [
        'Stand facing a sturdy knee-high box or bench holding dumbbells at your sides.',
        'Place your entire working foot flat on top of the box.',
        'Lean slightly forward and drive exclusively through that top heel to stand tall onto the box (avoid pushing off your bottom toes).',
        'Lower your trailing leg slowly back to the floor and repeat.',
      ],
    },
    'seated-calf-raise': {
      muscles: 'Soleus (Deep & Lower Calves)',
      breathing: 'Inhale dropping heels · Exhale raising up',
      steps: [
        'Sit on the machine, place balls of feet on the footplate, and lock the thigh pad snugly above your knees.',
        'Lift slightly to release the safety stopper.',
        'Lower your heels smoothly as far down as possible for a deep 2-second stretch.',
        'Drive upward onto your toes, pause 1 second at peak squeeze, and repeat slowly.',
      ],
    },
    'hanging-leg-raises': {
      muscles: 'Lower Abs · Hip Flexors · Grip',
      breathing: 'Exhale curling legs up · Inhale lowering slowly',
      steps: [
        'Hang from a pull-up bar (or brace forearms in a Captain’s Chair) with shoulders engaged and body still.',
        'Avoid swinging backward or using momentum.',
        'Curl your pelvis upward and raise your legs (bent knees or straight legs) until knees/toes pass hip height.',
        'Lower slowly with control back to the starting hang.',
      ],
    },
    'cable-crunches': {
      muscles: 'Upper & Mid Abs',
      breathing: 'Exhale crunching ribs down · Inhale returning',
      steps: [
        'Attach a rope to a high pulley, kneel on a mat 2–3 feet back, and hold the rope ends beside your temples.',
        'Lock your hips stationary above your knees—do not sit back onto your heels.',
        'Curl your ribcage downward toward your pelvis by flexing your spine and crunching your abs hard.',
        'Return slowly to an upright torso stretch while keeping tension on the abs.',
      ],
    },
    'plank-hold': {
      muscles: 'Deep Transverse Core · Shoulders · Glutes',
      breathing: 'Slow steady nasal breaths throughout the hold',
      steps: [
        'Place forearms flat on a mat with elbows directly beneath your shoulders and toes tucked behind you.',
        'Form a straight rigid line from head to heels—do not let hips drop or pike high.',
        'Squeeze your glutes, quads, and pull your belly button slightly inward toward your spine.',
        'Hold cleanly for your target seconds (logged in the Reps column) while breathing calmly.',
      ],
    },
    'russian-twists': {
      muscles: 'Obliques · Core Rotation',
      breathing: 'Exhale on each twist',
      steps: [
        'Sit on a mat with knees bent, lean torso back ~45° with a tall flat chest, and hold a plate or ball.',
        'Keep feet resting lightly on the floor (or lifted slightly for extra challenge).',
        'Rotate your entire ribcage and shoulders cleanly to the right, bringing the weight beside your hip.',
        'Rotate smoothly across center to the left side—count each twist cleanly.',
      ],
    },
    'bicycle-crunches': {
      muscles: 'Abs · Obliques',
      breathing: 'Exhale twisting each rep',
      steps: [
        'Lie flat on your back with fingertips lightly behind your ears (never pull on your neck) and legs raised in tabletop.',
        'Lift shoulder blades slightly off the mat by engaging your abs.',
        'Extend your right leg straight out while rotating your right armpit/elbow toward your left knee.',
        'Switch sides in a slow, controlled pedaling motion without rushing.',
      ],
    },
    'mountain-climbers': {
      muscles: 'Core · Cardio Fat Burn · Shoulders',
      breathing: 'Rhythmic fast breathing',
      steps: [
        'Start in a crisp high plank position with hands stacked directly under your shoulders.',
        'Keep hips level and low—avoid bouncing up and down.',
        'Drive one knee rapidly toward your chest, then snap it back while driving the opposite knee forward.',
        'Maintain a fast, steady sprint pace for your target seconds to torch calories.',
      ],
    },
    'incline-treadmill': {
      muscles: 'Fat Burn Cardio · Glutes · Calves',
      breathing: 'Steady conversational breathing',
      steps: [
        'Step onto the treadmill, set incline between 8% and 12%, and dial speed to a brisk 4.5–5.5 km/h (2.8–3.4 mph).',
        'Walk upright without holding onto the front console—pump your arms naturally for maximum calorie burn.',
        'Keep your stride smooth and land softly on mid-foot.',
        'Log your total duration in minutes in the second column.',
      ],
    },
    'hiit-sprints': {
      muscles: 'High-Intensity Fat Loss · Conditioning',
      breathing: 'Deep recovery breaths during rest intervals',
      steps: [
        'Warm up for 3 minutes at an easy walk or light spin.',
        'Perform a high-effort sprint/all-out interval for 20–30 seconds (85–90% effort).',
        'Reduce to an easy walk or slow pedal for 60 seconds to recover your heart rate.',
        'Repeat for 8–10 rounds (~15 minutes total) and log total minutes.',
      ],
    },
    'rowing-machine': {
      muscles: 'Full-Body Fat Burn · Back · Legs',
      breathing: 'Exhale driving back · Inhale recovering forward',
      steps: [
        'Strap your feet onto the footplates and grab the handle with a relaxed overhand grip.',
        'Drive Phase: Push hard through your legs first, then lean torso slightly back, then pull handle to lower ribs.',
        'Recovery Phase: Reverse the order—extend arms forward first, hinge torso forward, then bend knees.',
        'Maintain a smooth rhythm (22–26 strokes/min) and log total minutes.',
      ],
    },
    'jump-rope': {
      muscles: 'Fat Burn Cardio · Calves · Coordination',
      breathing: 'Light steady rhythm',
      steps: [
        'Hold rope handles loosely at hip height with elbows tucked close to your ribs.',
        'Spin the rope primarily with compact wrist flicks—not big arm circles.',
        'Jump just 1–2 inches off the floor on the balls of your feet with soft knees.',
        'Perform continuous 2–3 minute rounds with 45s rest between sets.',
      ],
    },
    'stair-climber': {
      muscles: 'Fat Burn · Glutes · Quads · Calves',
      breathing: 'Steady deep rhythm',
      steps: [
        'Step onto the StairMaster and select a moderate steady pace (levels 5–8).',
        'Place your full foot onto each step and drive up through your heel/mid-foot to engage glutes.',
        'Keep hands resting only lightly on rails for balance—never lean your bodyweight onto your arms.',
        'Continue steadily for your target minutes.',
      ],
    },
    'kb-swings': {
      muscles: 'Posterior Chain · Explosive Fat Burn',
      breathing: 'Sharp exhale snapping hips at top · Inhale backswing',
      steps: [
        'Stand slightly wider than shoulder-width with a kettlebell ~1 foot in front of you; hinge back and grip it with both hands.',
        'Hike the kettlebell high between your upper thighs like a football snap.',
        'Explosively snap your hips forward and stand tall—let the hip power float the bell to chest height (do not lift with arms).',
        'Let gravity guide the bell back between your thighs into the next hip hinge.',
      ],
    },
  };

  function getExerciseGuide(exerciseOrId, category) {
    const id = typeof exerciseOrId === 'string' ? exerciseOrId : exerciseOrId?.exerciseId || exerciseOrId?.id;
    if (EXERCISE_GUIDES[id]) return EXERCISE_GUIDES[id];
    const cat = category || (typeof exerciseOrId === 'object' ? exerciseOrId?.category : 'upper');
    const catLabel = (CATEGORIES.find((c) => c.id === cat) || {}).label || 'Full Body';
    return {
      muscles: catLabel,
      breathing: 'Exhale on effort · Inhale on return',
      steps: [
        'Set your posture and brace your core before starting the movement.',
        'Perform the lowering (eccentric) phase slowly for 2 seconds under control.',
        'Drive smoothly through the target muscles without using body momentum.',
        'Pause briefly at full contraction, then reset cleanly for the next rep.',
      ],
    };
  }

  const FOOD_DATABASE = [
    { id: 'chicken-breast', name: 'Chicken Breast (Cooked)', serving: '150g', kcal: 248, protein: 46, carbs: 0, fats: 5 },
    { id: 'whey-scoop', name: 'Whey Protein Isolate', serving: '1 scoop (32g)', kcal: 125, protein: 25, carbs: 3, fats: 1.5 },
    { id: 'whole-eggs', name: 'Whole Boiled Eggs', serving: '3 large', kcal: 234, protein: 19, carbs: 2, fats: 16 },
    { id: 'egg-whites', name: 'Egg Whites', serving: '6 whites', kcal: 102, protein: 22, carbs: 1, fats: 0 },
    { id: 'paneer-lowfat', name: 'Low-Fat Paneer (Cottage Cheese)', serving: '150g', kcal: 265, protein: 28, carbs: 5, fats: 14 },
    { id: 'soya-chunks', name: 'Soya Chunks (Boiled)', serving: '50g dry', kcal: 172, protein: 26, carbs: 16, fats: 0.3 },
    { id: 'greek-yogurt', name: 'Greek Yogurt / Hung Curd', serving: '200g', kcal: 145, protein: 20, carbs: 8, fats: 3 },
    { id: 'tofu-firm', name: 'Firm Tofu Stir-Fry', serving: '150g', kcal: 185, protein: 20, carbs: 4, fats: 10 },
    { id: 'fish-grilled', name: 'Grilled Fish / Salmon', serving: '150g', kcal: 240, protein: 32, carbs: 0, fats: 11 },
    { id: 'dal-bowl', name: 'Moong / Toor Dal Bowl', serving: '1 bowl (220g)', kcal: 210, protein: 14, carbs: 34, fats: 2 },
    { id: 'chana-boiled', name: 'Boiled Chickpeas (Chana)', serving: '150g', kcal: 246, protein: 13, carbs: 41, fats: 4 },
    { id: 'sprouts-bowl', name: 'Moong Sprouts Salad', serving: '200g', kcal: 160, protein: 12, carbs: 26, fats: 1.5 },
    { id: 'besan-chilla', name: 'Besan Protein Chilla', serving: '2 pancakes', kcal: 260, protein: 14, carbs: 34, fats: 7 },
    { id: 'milk-lowfat', name: 'Low-Fat Milk (Toned)', serving: '300ml', kcal: 120, protein: 10, carbs: 15, fats: 2 },
    { id: 'white-rice', name: 'Steamed Rice (Cooked)', serving: '200g', kcal: 260, protein: 5, carbs: 56, fats: 0.5 },
    { id: 'wheat-roti', name: 'Whole Wheat Roti / Chapati', serving: '2 medium', kcal: 210, protein: 7, carbs: 42, fats: 2 },
    { id: 'rolled-oats', name: 'Rolled Oats', serving: '60g dry', kcal: 230, protein: 8, carbs: 40, fats: 4 },
    { id: 'sweet-potato', name: 'Boiled Sweet Potato', serving: '200g', kcal: 180, protein: 4, carbs: 41, fats: 0.2 },
    { id: 'banana-large', name: 'Ripe Banana', serving: '1 large (120g)', kcal: 108, protein: 1.3, carbs: 27, fats: 0.4 },
    { id: 'apple-med', name: 'Fresh Apple', serving: '1 medium (180g)', kcal: 95, protein: 0.5, carbs: 25, fats: 0.3 },
    { id: 'peanut-butter', name: 'Natural Peanut Butter', serving: '2 tbsp (32g)', kcal: 190, protein: 8, carbs: 7, fats: 16 },
    { id: 'almonds-pack', name: 'Roasted Almonds & Walnuts', serving: '28g', kcal: 168, protein: 6, carbs: 6, fats: 14 },
    { id: 'chicken-rice-bowl', name: 'Chicken & Rice Meal Prep Bowl', serving: '1 full bowl', kcal: 520, protein: 45, carbs: 58, fats: 9 },
    { id: 'masala-oats-eggs', name: 'Oats + Egg Whites Power Bowl', serving: '1 full bowl', kcal: 332, protein: 30, carbs: 41, fats: 4 },
  ];

  // Bodyweight multiplier ratios [Novice, Intermediate, Advanced, Elite]
  const STRENGTH_STANDARDS = {
    male: [
      { id: 'bench-press', name: 'Barbell Bench Press', ratios: [0.65, 1.0, 1.35, 1.75] },
      { id: 'back-squat', name: 'Barbell Back Squat', ratios: [0.9, 1.35, 1.8, 2.25] },
      { id: 'romanian-deadlift', name: 'Romanian Deadlift', ratios: [1.0, 1.5, 2.0, 2.5] },
      { id: 'barbell-row', name: 'Bent-Over Barbell Row', ratios: [0.6, 0.9, 1.2, 1.5] },
      { id: 'ohp-db', name: 'Overhead Shoulder Press', ratios: [0.45, 0.7, 0.95, 1.2] },
    ],
    female: [
      { id: 'bench-press', name: 'Barbell Bench Press', ratios: [0.4, 0.65, 0.9, 1.15] },
      { id: 'back-squat', name: 'Barbell Back Squat', ratios: [0.65, 1.0, 1.35, 1.75] },
      { id: 'romanian-deadlift', name: 'Romanian Deadlift', ratios: [0.75, 1.15, 1.55, 1.95] },
      { id: 'barbell-row', name: 'Bent-Over Barbell Row', ratios: [0.45, 0.7, 0.95, 1.2] },
      { id: 'ohp-db', name: 'Overhead Shoulder Press', ratios: [0.3, 0.48, 0.68, 0.88] },
    ],
  };

  global.GymData = {
    CATEGORIES,
    EXERCISE_CATALOG,
    FOOD_DATABASE,
    STRENGTH_STANDARDS,
    DEFAULT_PLAN,
    DEFAULT_PROFILE,
    toISODate,
    addDays,
    getPlanDayForDate,
    findCatalogExercise,
    buildWorkoutFromPlanDay,
    createSampleHistory,
    computeHealthMetrics,
    getExerciseImage,
    getExerciseGuide,
  };
})(window);
