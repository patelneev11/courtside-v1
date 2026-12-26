const { readFile, writeFile } = require("node:fs/promises");
const { withDangerousMod } = require("expo/config-plugins");

const unsignedDeclaration = "typedef NS_ENUM(NSUInteger, STPPaymentStatus);";
const signedDeclaration = "typedef NS_ENUM(NSInteger, STPPaymentStatus);";

module.exports = function withStripeIosInterop(config) {
  return withDangerousMod(config, ["ios", async (mod) => {
    const headerPath = require.resolve("@stripe/stripe-react-native/ios/StripeSwiftInterop.h", {
      paths: [mod.modRequest.projectRoot],
    });
    const header = await readFile(headerPath, "utf8");

    if (header.includes(unsignedDeclaration)) {
      await writeFile(headerPath, header.replace(unsignedDeclaration, signedDeclaration));
    } else if (!header.includes(signedDeclaration)) {
      throw new Error("Unexpected STPPaymentStatus declaration in StripeSwiftInterop.h; review the iOS Stripe patch.");
    }

    return mod;
  }]);
};
