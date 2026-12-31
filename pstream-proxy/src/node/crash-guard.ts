export default defineNitroPlugin(() => {
  process.on('unhandledRejection', (reason) => {
    console.error(
      'Unhandled promise rejection (ignored, not crashing):',
      reason,
    );
  });

  process.on('uncaughtException', (error) => {
    const message = `Uncaught exception, exiting: ${error?.stack || error}\n`;
    process.stderr.write(message, () => process.exit(1));
    setTimeout(() => process.exit(1), 2000).unref();
  });
});
