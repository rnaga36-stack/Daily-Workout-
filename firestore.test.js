const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_user_123";
const BOB_UID = "bob_user_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function validProfile(uid, ts = new Date(Date.now() - 2000)) {
  return {
    userId: uid,
    displayName: "நாகராஜன்",
    heightCm: 172.0,
    weightKg: 72.0,
    age: 32,
    gender: "Male",
    activityLevel: "Moderate",
    preferredDiet: "vegetarian",
    preferredLocale: "ta",
    createdAt: ts,
    updatedAt: ts,
  };
}

function validDailyLog(dateKey = "2026-12-09", ts = new Date(Date.now() - 2000)) {
  return {
    dateKey,
    caloriesConsumed: 1450,
    waterMl: 1750,
    stepsCount: 7400,
    sleepHours: 7.5,
    habitWater: false,
    habitWorkout: false,
    habitGreens: true,
    habitSunlight: true,
    habitStretching: false,
    habitSleep: true,
    workoutsCompleted: 0,
    createdAt: ts,
    updatedAt: ts,
  };
}

function validWorkoutSession(ts = new Date(Date.now() - 2000)) {
  return {
    dayNumber: 3,
    routineTitle: "Neck, Head & Shoulders",
    setsCompleted: 9,
    totalReps: 108,
    durationSeconds: 780,
    dateKey: "2026-12-09",
    createdAt: ts,
    updatedAt: ts,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users cannot read or write profiles, daily_logs, or workout_sessions", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set(validProfile(ALICE_UID))
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("daily_logs").get()
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("workout_sessions")
      .get()
  );
});

test("Owner can create and partially update UserProfile; rejects ghost fields & immutable edits", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 10000);
  const profileRef = aliceDb.collection("users").doc(ALICE_UID);

  await assertSucceeds(profileRef.set(validProfile(ALICE_UID, created)));
  await assertSucceeds(profileRef.get());

  // Valid partial update
  await assertSucceeds(
    profileRef.update({
      weightKg: 70.5,
      preferredLocale: "en",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject ghost field (Shadow Update test)
  await assertFails(
    profileRef.update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject immutable createdAt mutation
  await assertFails(
    profileRef.update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject out-of-range weight
  await assertFails(
    profileRef.update({
      weightKg: 999,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject listing /users collection
  await assertFails(aliceDb.collection("users").get());
});

test("Owner can create, list, and partially update DailyHealthLog; rejects invalid ID or future timestamp", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 10000);
  const logsCol = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("daily_logs");

  // Empty subcollection list must succeed
  await assertSucceeds(logsCol.orderBy("dateKey", "desc").limit(7).get());

  // Create valid daily log
  await assertSucceeds(logsCol.doc("2026-12-09").set(validDailyLog("2026-12-09", created)));

  // Partial update of water + habitWater
  await assertSucceeds(
    logsCol.doc("2026-12-09").update({
      waterMl: 2550,
      habitWater: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject mismatched dateKey vs doc ID
  await assertFails(
    logsCol.doc("2026-12-08").set(validDailyLog("2026-12-09", created))
  );

  // Reject future timestamp
  await assertFails(
    logsCol
      .doc("2026-12-10")
      .set(validDailyLog("2026-12-10", new Date(Date.now() + 60000)))
  );

  // Reject unexpected @DocumentId "id" key on create
  await assertFails(
    logsCol.doc("2026-12-07").set({
      ...validDailyLog("2026-12-07", created),
      id: "2026-12-07",
    })
  );
});

test("Owner can create and list WorkoutSessionRecord; updates are rejected (immutable log)", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const sessionsCol = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("workout_sessions");

  await assertSucceeds(sessionsCol.orderBy("createdAt", "desc").limit(20).get());
  await assertSucceeds(sessionsCol.doc("session_1").set(validWorkoutSession()));
  await assertFails(
    sessionsCol.doc("session_1").update({ setsCompleted: 99 })
  );
  await assertSucceeds(sessionsCol.doc("session_1").delete());
});

test("Cross-user isolation: Bob cannot read or modify Alice's profile, logs, or sessions", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.firestore();
    await adminDb.collection("users").doc(ALICE_UID).set(validProfile(ALICE_UID));
    await adminDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("daily_logs")
      .doc("2026-12-09")
      .set(validDailyLog("2026-12-09"));
    await adminDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("workout_sessions")
      .doc("session_1")
      .set(validWorkoutSession());
  });

  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({ displayName: "Hijacked" })
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("daily_logs").get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("daily_logs")
      .doc("2026-12-09")
      .update({ waterMl: 0 })
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("workout_sessions")
      .get()
  );
});
