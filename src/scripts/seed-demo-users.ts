import { MongoClient } from "mongodb";
import { auth } from "../config/auth";
import {
  buildConnectionUri,
  connectToDatabase,
  disconnectFromDatabase,
  getDatabaseName,
} from "../config/mongoose";
import { UserProfile, type SellerStatus, type UserRole } from "../models/user";

// Must match the demo credentials shown on the client /signin page.
const DEMO_PASSWORD = "bechedaw123";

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
      await authUsers.updateOne({ email: account.email }, { $set: { role: account.role } });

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
