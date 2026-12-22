import { MongoClient } from "mongodb";
import { auth } from "../config/auth.ts";
import {
  buildConnectionUri,
  connectToDatabase,
  disconnectFromDatabase,
  getDatabaseName,
} from "../config/mongoose.ts";
import { UserProfile, type SellerStatus, type UserRole } from "../models/user.ts";

// Must match the demo credentials shown on the client /signin page.
// Complies with the server-enforced password policy (8–128 chars, at least
// one uppercase and one lowercase letter) so new demo users can be created
// through `auth.api.signUpEmail` (its sign-up hook enforces the policy).
// Demo-only value: never use for production or real accounts.
const DEMO_PASSWORD = "Bechedaw123";

const DEMO_ACCOUNTS: Array<{ email: string; name: string; role: UserRole }> = [
  { email: "buyer@bechedaw.com", name: "Tasnim Rahman", role: "user" },
  { email: "seller@bechedaw.com", name: "Rafi Ahmed", role: "seller" },
  { email: "admin@bechedaw.com", name: "Bechedaw Admin", role: "admin" },
];

function sellerStatusFor(role: UserRole): SellerStatus {
  return role === "seller" ? "approved" : "none";
}

async function seedDemoUsers(): Promise<void> {
  await connectToDatabase();
  const client = new MongoClient(buildConnectionUri());

  try {
    await client.connect();
    const dbName = getDatabaseName();
    const db = dbName ? client.db(dbName) : client.db();
    const authUsers = db.collection("user");

    for (const account of DEMO_ACCOUNTS) {
      const existing = await authUsers.findOne({ email: account.email });
      let authUserId: string;

      if (existing) {
        authUserId = String(existing._id);
        console.log(`exists  ${account.email} (password unchanged)`);
      } else {
        const result = await auth.api.signUpEmail({
          body: {
            name: account.name,
            email: account.email,
            password: DEMO_PASSWORD,
          },
        });
        authUserId = result.user.id;
        console.log(`created ${account.email}`);
      }

      // `role` is input:false on Better Auth, so demo roles are assigned here.
      // Demo accounts are treated as verified so the profile page can show a
      // real, session-backed "Verified" state.
      await authUsers.updateOne(
        { email: account.email },
        { $set: { role: account.role, emailVerified: true } },
      );

      await UserProfile.findOneAndUpdate(
        { authUserId },
        {
          $set: {
            name: account.name,
            email: account.email,
            image: null,
            role: account.role,
            sellerStatus: sellerStatusFor(account.role),
            isBanned: false,
            language: "en",
            currency: "BDT",
            ...(account.role === "seller"
              ? {
                  phone: "+880 1712-345678",
                  city: "Dhaka",
                  bio: "Curating quality pre-loved electronics, books and home goods from Dhaka.",
                }
              : { phone: "", city: "", bio: "" }),
          },
        },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
      );
      console.log(`synced  ${account.email} -> role=${account.role}`);
    }
  } finally {
    await client.close();
    await disconnectFromDatabase();
  }
}

seedDemoUsers()
  .then(() => {
    console.log("Demo users ready.");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Failed to seed demo users:", error);
    process.exit(1);
  });
