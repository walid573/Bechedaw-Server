import { connectToDatabase, getMongooseConnection } from "./src/config/mongoose.ts";

await connectToDatabase();
try {
  const db = getMongooseConnection().db;
  if (db) {
    const session = await db.collection("session").findOne({});
    console.log("Session document:", JSON.stringify(session, null, 2));
  }
} finally {
  await import("./src/config/mongoose.ts").then(m => m.disconnectFromDatabase());
}