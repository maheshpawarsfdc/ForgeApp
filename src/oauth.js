export const oauthCallback = async (req) => {
  const code = req.queryParameters?.code;

  console.log("Authorization Code:", code);

  return {
    statusCode: 200,
    body: `Authorization successful. Code received: ${code}`
  };
};
